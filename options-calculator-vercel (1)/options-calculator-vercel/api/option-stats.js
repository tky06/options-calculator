// Vercel Serverless Function: /api/option-stats
// Supports Moomoo format ("NVDA 270319 120.00P"), OCC format ("NVDA270319P00120000"),
// or bare ticker ("NVDA"). Zero external npm dependencies (uses Node 18+ fetch).

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

// Module-level cache for Yahoo Finance cookie + crumb across warm invocations
let cachedAuth = { cookie: '', crumb: '', expiresAt: 0 };

function parseOptionSymbol(rawInput) {
  const cleaned = String(rawInput || '').trim().toUpperCase().replace(/\s+/g, ' ');
  if (!cleaned) return null;

  // 1. Moomoo / Broker spaced format: "NVDA 270319 120.00P" or "NVDA 270319 P 120.00" or "NVDA 2027-03-19 120P"
  let m = cleaned.match(/^([A-Z]{1,6})\s+(\d{6}|\d{4}-\d{2}-\d{2})\s+(\d+(?:\.\d+)?)\s*([CP])$/);
  if (!m) {
    m = cleaned.match(/^([A-Z]{1,6})\s+(\d{6}|\d{4}-\d{2}-\d{2})\s+([CP])\s*(\d+(?:\.\d+)?)$/);
    if (m) m = [m[0], m[1], m[2], m[4], m[3]];
  }
  if (m) {
    const ticker = m[1];
    const dateToken = m[2];
    const strike = parseFloat(m[3]);
    const cp = m[4];
    const expiryDate = dateToken.includes('-')
      ? dateToken
      : `20${dateToken.slice(0, 2)}-${dateToken.slice(2, 4)}-${dateToken.slice(4, 6)}`;
    return buildParsedResult(ticker, expiryDate, strike, cp);
  }

  // 2. Standard OCC 21-char format: "NVDA270319P00120000"
  const occ = cleaned.replace(/\s+/g, '').match(/^([A-Z]{1,6})(\d{6})([CP])(\d{8})$/);
  if (occ) {
    const ticker = occ[1];
    const yymmdd = occ[2];
    const cp = occ[3];
    const strike = parseInt(occ[4], 10) / 1000;
    const expiryDate = `20${yymmdd.slice(0, 2)}-${yymmdd.slice(2, 4)}-${yymmdd.slice(4, 6)}`;
    return buildParsedResult(ticker, expiryDate, strike, cp);
  }

  // 3. Bare ticker only: "NVDA"
  const bare = cleaned.match(/^([A-Z]{1,6})$/);
  if (bare) {
    return {
      ticker: bare[1],
      mode: null,
      strike: null,
      expiryDate: null,
      expiryUnix: null,
      dte: null,
      occSymbol: null,
      isOptionContract: false
    };
  }

  return null;
}

function buildParsedResult(ticker, expiryDate, strike, cp) {
  const parts = expiryDate.split('-').map(Number);
  const expUtc = Date.UTC(parts[0], parts[1] - 1, parts[2]);
  const expiryUnix = Math.floor(expUtc / 1000);
  const nowUtc = Date.now();
  const dte = Math.max(0, Math.ceil((expUtc - nowUtc) / 86400000));
  const yymmdd = expiryDate.slice(2, 4) + expiryDate.slice(5, 7) + expiryDate.slice(8, 10);
  const strikePadded = String(Math.round(strike * 1000)).padStart(8, '0');
  const occSymbol = `${ticker}${yymmdd}${cp}${strikePadded}`;

  return {
    ticker,
    mode: cp === 'C' ? 'call' : 'put',
    strike,
    expiryDate,
    expiryUnix,
    dte,
    occSymbol,
    isOptionContract: true
  };
}

async function getYahooAuth() {
  if (cachedAuth.crumb && Date.now() < cachedAuth.expiresAt) {
    return cachedAuth;
  }

  // Step 1: Obtain session cookie from fc.yahoo.com
  const cookieResp = await fetch('https://fc.yahoo.com', {
    headers: { 'User-Agent': UA },
    redirect: 'manual'
  });

  let rawCookies = [];
  if (typeof cookieResp.headers.getSetCookie === 'function') {
    rawCookies = cookieResp.headers.getSetCookie();
  } else {
    const single = cookieResp.headers.get('set-cookie');
    if (single) rawCookies = [single];
  }
  const cookie = rawCookies.map(c => c.split(';')[0]).join('; ');

  // Step 2: Obtain crumb
  const crumbResp = await fetch('https://query1.finance.yahoo.com/v1/test/getcrumb', {
    headers: {
      'User-Agent': UA,
      'Cookie': cookie
    }
  });

  if (!crumbResp.ok) {
    throw new Error(`Yahoo crumb fetch failed (${crumbResp.status})`);
  }
  const crumb = (await crumbResp.text()).trim();
  cachedAuth = { cookie, crumb, expiresAt: Date.now() + 25 * 60 * 1000 };
  return cachedAuth;
}

async function fetchYahooOptions(ticker, expiryUnix) {
  const auth = await getYahooAuth();
  const params = new URLSearchParams({ crumb: auth.crumb });
  if (expiryUnix) params.set('date', String(expiryUnix));

  const url = `https://query1.finance.yahoo.com/v7/finance/options/${encodeURIComponent(ticker)}?${params.toString()}`;
  const resp = await fetch(url, {
    headers: {
      'User-Agent': UA,
      'Cookie': auth.cookie,
      'Accept': 'application/json'
    }
  });

  if (resp.status === 401 || resp.status === 403) {
    // Invalidate cached crumb once and retry
    cachedAuth = { cookie: '', crumb: '', expiresAt: 0 };
    const freshAuth = await getYahooAuth();
    const retryParams = new URLSearchParams({ crumb: freshAuth.crumb });
    if (expiryUnix) retryParams.set('date', String(expiryUnix));
    const retryResp = await fetch(
      `https://query1.finance.yahoo.com/v7/finance/options/${encodeURIComponent(ticker)}?${retryParams.toString()}`,
      { headers: { 'User-Agent': UA, 'Cookie': freshAuth.cookie, 'Accept': 'application/json' } }
    );
    if (!retryResp.ok) throw new Error(`Yahoo options lookup failed (${retryResp.status})`);
    return retryResp.json();
  }

  if (!resp.ok) {
    throw new Error(`Yahoo options lookup failed (${resp.status})`);
  }
  return resp.json();
}

async function fetchYahooSpotFallback(ticker) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1d&range=5d`;
  const resp = await fetch(url, { headers: { 'User-Agent': UA } });
  if (!resp.ok) return null;
  const data = await resp.json();
  const meta = data?.chart?.result?.[0]?.meta;
  return meta?.regularMarketPrice || meta?.previousClose || null;
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const rawSymbol = req.query?.symbol || '';
  const parsed = parseOptionSymbol(rawSymbol);

  if (!parsed) {
    return res.status(400).json({
      ok: false,
      error: 'Unrecognized symbol format. Try "NVDA 270319 120.00P", "NVDA270319P00120000", or "NVDA".'
    });
  }

  try {
    const chainJson = await fetchYahooOptions(parsed.ticker, parsed.expiryUnix);
    const result = chainJson?.optionChain?.result?.[0];

    if (!result) {
      return res.status(404).json({
        ok: false,
        parsed,
        error: `No options chain found for ${parsed.ticker}.`
      });
    }

    const quote = result.quote || {};
    const stockPrice = Number(quote.regularMarketPrice || quote.postMarketPrice || quote.previousClose || 0);
    const expirationDates = Array.isArray(result.expirationDates) ? result.expirationDates : [];
    const optionsBlock = result.options?.[0] || {};
    const calls = Array.isArray(optionsBlock.calls) ? optionsBlock.calls : [];
    const puts = Array.isArray(optionsBlock.puts) ? optionsBlock.puts : [];

    // Estimate common strike interval from chain
    const strikes = (Array.isArray(result.strikes) ? result.strikes : []).slice().sort((a, b) => a - b);
    let strikeStep = 5;
    if (strikes.length >= 2) {
      const diffs = [];
      for (let i = 1; i < strikes.length; i++) {
        const d = Number((strikes[i] - strikes[i - 1]).toFixed(2));
        if (d > 0) diffs.push(d);
      }
      if (diffs.length) {
        diffs.sort((a, b) => a - b);
        strikeStep = diffs[Math.floor(diffs.length / 2)];
      }
    }

    let contract = null;
    if (parsed.isOptionContract) {
      const list = parsed.mode === 'call' ? calls : puts;
      contract = list.find(c => c.contractSymbol === parsed.occSymbol)
        || list.find(c => Math.abs(Number(c.strike) - parsed.strike) < 0.01)
        || null;
    }

    let optionStats = null;
    if (contract) {
      const bid = Number(contract.bid || 0);
      const ask = Number(contract.ask || 0);
      const last = Number(contract.lastPrice || 0);
      const mid = (bid > 0 && ask > 0) ? Number(((bid + ask) / 2).toFixed(2)) : last;
      const ivPct = contract.impliedVolatility != null ? Number((Number(contract.impliedVolatility) * 100).toFixed(2)) : null;

      optionStats = {
        contractSymbol: contract.contractSymbol,
        strike: Number(contract.strike),
        bid,
        ask,
        lastPrice: last,
        midPrice: mid,
        iv: ivPct,
        openInterest: Number(contract.openInterest || 0),
        volume: Number(contract.volume || 0),
        inTheMoney: Boolean(contract.inTheMoney)
      };
    }

    return res.status(200).json({
      ok: true,
      source: 'yahoo_finance',
      fetchedAt: new Date().toISOString(),
      parsed,
      quote: {
        ticker: parsed.ticker,
        shortName: quote.shortName || quote.longName || parsed.ticker,
        stockPrice,
        regularMarketChangePercent: Number(quote.regularMarketChangePercent || 0),
        strikeStep
      },
      contractFound: Boolean(optionStats),
      optionStats,
      availableExpiries: expirationDates.slice(0, 12).map(ts => new Date(ts * 1000).toISOString().slice(0, 10))
    });
  } catch (err) {
    // Fallback to spot price only if options chain endpoint is temporarily rate-limited
    try {
      const fallbackSpot = await fetchYahooSpotFallback(parsed.ticker);
      return res.status(200).json({
        ok: true,
        partial: true,
        source: 'yahoo_chart_fallback',
        fetchedAt: new Date().toISOString(),
        parsed,
        quote: {
          ticker: parsed.ticker,
          shortName: parsed.ticker,
          stockPrice: fallbackSpot || null,
          strikeStep: 5
        },
        contractFound: false,
        optionStats: null,
        warning: `Live option chain was rate-limited (${err.message}). Loaded spot price & parsed symbol fields.`
      });
    } catch (_) {
      return res.status(502).json({
        ok: false,
        parsed,
        error: `Could not fetch live stats right now: ${err.message}`
      });
    }
  }
};
