# Buy Call & Buy Put Options Calculator (Vercel-Ready)

Dark-mode options calculator with a zero-dependency Vercel Serverless API (`/api/option-stats`) that parses Moomoo/OCC option symbols (such as `NVDA 270319 120.00P` or `NVDA270319P00120000`) and fetches live underlying stock price, option mid/bid/ask price, Implied Volatility (IV), DTE, and Open Interest.

## Project Structure

```
options-calculator-vercel/
├── api/
│   └── option-stats.js    # Vercel serverless endpoint (/api/option-stats?symbol=...)
├── public/
│   └── index.html         # Complete interactive dashboard UI
├── package.json
├── vercel.json
└── README.md
```

## Deploy to Vercel in 2 Minutes

### Option 1: Vercel CLI
```bash
cd options-calculator-vercel
npx vercel --prod
```

### Option 2: GitHub + Vercel Dashboard
1. Push this folder to a GitHub repository.
2. Open [vercel.com/new](https://vercel.com/new), import the repository, and click **Deploy** (no build command or environment variables required).
3. Open your live Vercel URL and test `NVDA 270319 120.00P` in the **Option Symbol Lookup** bar.

## Supported Symbol Formats
- **Moomoo / Broker format:** `NVDA 270319 120.00P`, `AAPL 280121 190C`, `TSLA 2027-05-21 335P`
- **Standard OCC format:** `NVDA270319P00120000`, `GOOGL280121C00175000`
- **Ticker only:** `NVDA`, `GOOGL`, `SPY` (fetches live stock price & auto-calculates recommended ATM strike)
