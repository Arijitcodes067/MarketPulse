import { getMarket, sendError } from '../lib/market.js';

export default async function handler(request, response) {
  if (request.method !== 'GET') return response.status(405).end();
  if (!process.env.CRON_SECRET || request.headers.authorization !== 'Bearer ' + process.env.CRON_SECRET) {
    return response.status(401).end();
  }
  try {
    const market = await getMarket('IBM');
    return response.status(market.notice ? 503 : 200).json({
      fetched_at: market.fetched_at, notice: market.notice,
    });
  } catch (error) {
    return sendError(response, error);
  }
}
