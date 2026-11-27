import mongoose from 'mongoose';
import IORedis, { type Redis } from 'ioredis';
import { config } from '../../config';
import { logger } from '../logger';

export async function connectMongo(uri = config.mongoUri): Promise<typeof mongoose> {
  mongoose.set('strictQuery', true);
  const conn = await mongoose.connect(uri, { serverSelectionTimeoutMS: 5000 });
  logger.info('MongoDB connected');
  return conn;
}

export async function disconnectMongo(): Promise<void> {
  await mongoose.disconnect();
}

let redis: Redis | undefined;

/** BullMQ requires maxRetriesPerRequest: null on its connections. */
export function getRedis(): Redis {
  if (!redis) {
    redis = new IORedis(config.redisUrl, { maxRetriesPerRequest: null, lazyConnect: false });
    redis.on('error', (err) => logger.error({ err: err.message }, 'Redis error'));
  }
  return redis;
}

export async function closeRedis(): Promise<void> {
  if (redis) {
    await redis.quit().catch(() => undefined);
    redis = undefined;
  }
}
