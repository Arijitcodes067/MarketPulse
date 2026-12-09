import { searchMarket, sendError } from '../lib/market.js';

export default async function handler(request, response) {
  if (request.method !== 'GET') return response.status(405).end();
  const term = String(request.query.q || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!/^[a-z0-9][a-z0-9 .&'():-]{0,63}$/.test(term)) {
    return response.status(400).json({ error: 'Enter a company name or ticker.' });
  }
  try {
    const matches = await searchMarket(term);
    response.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=60');
    return response.status(200).json({ matches });
  } catch (error) {
    return sendError(response, error);
  }
}
