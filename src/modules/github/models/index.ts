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
