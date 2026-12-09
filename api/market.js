import { getMarket, sendError, validSymbol } from '../lib/market.js';

export default async function handler(request, response) {
  if (request.method !== 'GET') return response.status(405).end();
  const symbol = String(request.query.symbol || 'IBM').trim().toUpperCase();
  if (!validSymbol(symbol)) return response.status(400).json({ error: 'Enter a valid market ticker.' });
  try {
    const market = await getMarket(symbol);
    response.setHeader('Cache-Control', 'public, s-maxage=600, stale-while-revalidate=60');
    return response.status(200).json(market);
  } catch (error) {
    return sendError(response, error);
  }
}
