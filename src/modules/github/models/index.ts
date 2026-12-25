import mongoose, { Schema, type Model } from 'mongoose';

export type LeanDoc = Record<string, any> & { _id: mongoose.Types.ObjectId };

/**
 * A person who signed in with GitHub. Only identity and which app installations they can use are stored: no GitHub user token
 * is kept, and repo access is always checked against the installation, never taken from the browser.
 */
const userSchema = new Schema(
  {
    githubId: { type: Number, required: true, unique: true },
    login: { type: String, required: true },
    avatarUrl: { type: String, default: null },
    installations: { type: [{ id: Number, account: String, repositorySelection: String, _id: false }], default: [] },
    lastLoginAt: { type: Date, default: () => new Date() },
  },
  { timestamps: true, versionKey: false },
);

export const GithubUserDoc: Model<any> = mongoose.models.GithubUser ?? mongoose.model('GithubUser', userSchema);

/** One pull request RankPilot opened for a user (what was asked, what was applied, what was skipped and why). */
const publishSchema = new Schema(
  {
    userId: { type: String, required: true, index: true },
    handoffId: { type: String, required: true },
    pageUrl: { type: String, required: true },
    repo: { type: String, required: true },
    pullRequestUrl: { type: String, required: true },
    pullRequestNumber: { type: Number, required: true },
    branch: { type: String, required: true },
    results: { type: Schema.Types.Mixed, default: [] },
  },
  { timestamps: true, versionKey: false },
);
export const GithubPublishDoc: Model<any> = mongoose.models.GithubPublish ?? mongoose.model('GithubPublish', publishSchema);

/**
 * The one pull request RankPilot keeps open per repository, base branch and kind of change, instead of a new pull request
 * for every batch: page updates in one ("pages"), new pages in another ("new-pages"). New batches are added to it as
 * commits until a person merges or closes it; then the next batch opens a new one.
 */
const rollingSchema = new Schema(
  {
    /** owner/name#base#lane, lower case */
    key: { type: String, required: true, unique: true },
    installationId: { type: Number, required: true },
    repo: { type: String, required: true },
    base: { type: String, required: true },
    lane: { type: String, enum: ['pages', 'new-pages'], required: true },
    /** { number, url, branch }, or null when none is open */
    pr: { type: Schema.Types.Mixed, default: null },
    /** the branch about to be opened: after a crash, the pull request opened from it is found again instead of opening a second */
    opening: { type: String, default: null },
    /** what GitHub said last: { at, mergeable, conflict, note } */
    state: { type: Schema.Types.Mixed, default: null },
    lastCommitAt: { type: Date, default: null },
    lease: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: true, versionKey: false, minimize: false },
);
export const GithubRollingPr: Model<LeanDoc> = (mongoose.models.GithubRollingPr as Model<LeanDoc>) ?? (mongoose.model('GithubRollingPr', rollingSchema, 'github_rolling_prs') as unknown as Model<LeanDoc>);

/** Choices about one repository that a person makes in RankPilot. */
const repoSettingsSchema = new Schema(
  {
    repo: { type: String, required: true, unique: true },
    /** text the website wants in a commit message before it builds a preview (e.g. "[preview]"), found in its own build rule */
    previewTag: { type: String, default: null },
    /** previews RankPilot may ask for a day; each is a full build that costs money. 0 = never */
    previewsPerDay: { type: Number, default: 0 },
    /** days (YYYY-MM-DD) on which previews were asked for */
    previews: { type: [String], default: [] },
  },
  { timestamps: true, versionKey: false },
);
export const GithubRepoSettings: Model<LeanDoc> = (mongoose.models.GithubRepoSettings as Model<LeanDoc>) ?? (mongoose.model('GithubRepoSettings', repoSettingsSchema, 'github_repo_settings') as unknown as Model<LeanDoc>);
