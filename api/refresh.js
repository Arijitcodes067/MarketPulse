import { getMarket, sendError } from '../lib/market.js';

export default async function handler(request, response) {
  if (request.method !== 'GET') return response.status(405).end();
  if (!process.env.CRON_SECRET || request.headers.authorization !== 'Bearer ' + process.env.CRON_SECRET) {
    return response.status(401).end();
  }
  const markets = await Promise.allSettled(['IBM', 'SPY'].map(getMarket));
  const failure = markets.find((result) => result.status === 'rejected');
  if (failure) return sendError(response, failure.reason);
  const status = markets.map(({ value }) => ({
    symbol: value.symbol, fetched_at: value.fetched_at, notice: value.notice,
  }));
  return response.status(status.some((market) => market.notice) ? 503 : 200).json(status);
}
