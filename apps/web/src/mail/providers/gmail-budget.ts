import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";

import { auth } from "@googleapis/gmail";

import { isRecord } from "@/lib/guards";

const UNITS_PER_MINUTE = 5_400;
const FOREGROUND_RESERVE = 2_000;
const REFILL_PER_MS = UNITS_PER_MINUTE / 60_000;
const MAX_KEYS = 500;

interface Bucket {
  units: number;
  at: number;
  queue: Promise<void>;
}

const background = new AsyncLocalStorage<true>();
const buckets = new Map<string, Bucket>();
const accounts = new Map<string, string>();

export function inBackground<T>(work: () => Promise<T>): Promise<T> {
  return background.run(true, work);
}

export function rememberAccount(accessToken: string, email: string): void {
  if (accounts.size > MAX_KEYS) accounts.clear();
  accounts.set(accessToken, email.toLowerCase());
}

const COSTS: [method: string, path: RegExp, units: number][] = [
  ["GET", /\/messages\/[^/]+\/attachments\/[^/]+$/, 20],
  ["GET", /\/messages$/, 5],
  ["POST", /\/messages\/batchModify$/, 50],
  ["POST", /\/messages\/batchDelete$/, 50],
  ["POST", /\/messages\/[^/]+\/modify$/, 5],
  ["POST", /\/messages\/[^/]+\/(trash|untrash)$/, 20],
  ["POST", /\/messages\/send$/, 100],
  ["GET", /\/threads$/, 10],
  ["GET", /\/history$/, 2],
  ["GET", /\/labels(\/[^/]+)?$/, 1],
  ["GET", /\/profile$/, 1],
  ["GET", /\/drafts$/, 5],
  ["POST", /\/drafts(\/send)?$/, 10],
];

function costOf(method: string, url: string, format: unknown): number {
  const path = new URL(url).pathname;
  const full = format === undefined || format === "full" || format === "raw";
  if (method === "GET" && /\/messages\/[^/]+$/.test(path)) return full ? 60 : 20;
  if (method === "GET" && /\/threads\/[^/]+$/.test(path)) return full ? 120 : 40;
  return COSTS.find(([m, re]) => m === method && re.test(path))?.[2] ?? 20;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function bucketFor(key: string): Bucket {
  let bucket = buckets.get(key);
  if (!bucket) {
    if (buckets.size > MAX_KEYS) buckets.clear();
    bucket = { units: UNITS_PER_MINUTE, at: Date.now(), queue: Promise.resolve() };
    buckets.set(key, bucket);
  }
  return bucket;
}

async function spend(key: string, units: number, low: boolean): Promise<void> {
  const bucket = bucketFor(key);
  const floor = low ? FOREGROUND_RESERVE : 0;
  const take = async () => {
    while (true) {
      const now = Date.now();
      bucket.units = Math.min(UNITS_PER_MINUTE, bucket.units + (now - bucket.at) * REFILL_PER_MS);
      bucket.at = now;
      if (bucket.units - units >= floor) {
        bucket.units -= units;
        return;
      }
      // oxlint-disable-next-line eslint/no-await-in-loop -- waits for the budget to refill
      await pause(Math.ceil((units + floor - bucket.units) / REFILL_PER_MS));
    }
  };
  if (!low) {
    await take();
    return;
  }
  const turn = bucket.queue.then(take);
  bucket.queue = turn.catch(() => undefined);
  await turn;
}

type RequestOptions = Parameters<InstanceType<typeof auth.OAuth2>["request"]>[0];

export class BudgetedOAuth2 extends auth.OAuth2 {
  private readonly accessToken: string;

  constructor(accessToken: string) {
    super();
    this.accessToken = accessToken;
  }

  protected override async requestAsync<T>(opts: RequestOptions, reAuthRetried?: boolean) {
    const params: unknown = opts.params;
    const key = accounts.get(this.accessToken) ?? this.accessToken;
    const url = typeof opts.url === "string" ? opts.url : String(opts.url);
    await spend(
      key,
      costOf(opts.method ?? "GET", url, isRecord(params) ? params.format : undefined),
      !!background.getStore(),
    );
    return super.requestAsync<T>(opts, reAuthRetried);
  }
}
