import mongoose, { Schema, type Model } from 'mongoose';

/** Small operational records shared by every instance, e.g. the result of the last cron tick. */
const stateSchema = new Schema(
  {
    key: { type: String, required: true, unique: true },
    value: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: true, versionKey: false, minimize: false },
);

export const SystemState: Model<any> = mongoose.models.SystemState ?? mongoose.model('SystemState', stateSchema, 'system_state');
