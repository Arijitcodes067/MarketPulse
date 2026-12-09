import { getMarket, getWeeklyHistory, sendError, validSymbol } from '../lib/market.js';
import { compareWeeklyReturns } from '../lib/analytics.js';

export default async function handler(request, response) {
  if (request.method !== 'GET') return response.status(405).end();
  const symbol = String(request.query.symbol || '').trim().toUpperCase();
  if (!validSymbol(symbol)) return response.status(400).json({ error: 'Enter a valid market ticker.' });
  try {
    if (symbol !== 'SPY') await getMarket('SPY');
    const stock = await getWeeklyHistory(symbol);
    const benchmark = symbol === 'SPY' ? stock : await getWeeklyHistory('SPY');
    const windows = Object.fromEntries([4, 13, 52].map((window) => [
      window, compareWeeklyReturns(stock, benchmark, window),
    ]));
    response.setHeader('Cache-Control', 'public, s-maxage=900, stale-while-revalidate=60');
    return response.status(200).json({ symbol, benchmark: 'SPY', windows });
  } catch (error) {
    return sendError(response, error);
  }
}
