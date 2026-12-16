# Anchorline news pilot

A system that reads public news and filings, paper-trades US stocks on what it finds, reports by email and shows its record on a dashboard. It runs by itself. It uses Alpaca's paper account only: no live-trading address exists in the code.

## How it works

Supabase calls `/api/tick` every five minutes. Each run goes through these steps, and each step decides whether it is due:

1. **Email.** Reads new mail. It follows a change only if it comes from Karthik's address and Gmail has verified the sender. Other mail is logged and not followed.
2. **Orders.** Checks with the broker what filled, and records it.
3. **Learning.** When a trade closes, its source gains trust for a profit and loses trust for a loss. The AI also sees the last 15 results.
4. **Report.** Sends one email in the hour before each US market open, quiet days included, and a closing report when the pilot ends.
5. **Selling.** Loss limit, profit target, end of the holding period, last day, bad news, or an instruction from Karthik.
6. **News.** Collects articles. While the market is open, Gemini 3.5 Flash-Lite (3.1 when it is overloaded) judges them and the code decides whether a purchase is allowed.

The AI proposes and the code decides. `src/lib/rules.ts` and `tryBuy` in `src/lib/engine.ts` enforce every limit.

| Condition | Start value |
|---|---|
| Most in one stock | 10% (buys are sized at 8% or less, and anything over 10% is trimmed) |
| Longest hold | 3 trading days, counting the buy day |
| Cash always kept | 5%, and never any borrowing |
| Sell if down / up | 3% / 6% |
| Score needed to buy | 50 (AI confidence × trust in the source) |

Sources: Alpaca's news feed, with each publisher trusted separately, SEC 8-K filings, Federal Reserve releases and PR Newswire.

## Dashboard

`/` is Karthik's full picture, `/family` is an example family's share (one-fourteenth), and `/owner` is Mr Anand's summary. There is no login, so anyone with the link can open all three.

## Setting up

```bash
npm install
cp .env.example .env.local   # then fill it in
npm run check                # tests every connection
npm run migrate              # creates the tables
vercel link && npm run env:push && vercel deploy --prod
npm run schedule             # after APP_URL is set in .env.local
npm run trading:on           # starts the pilot
```

`npm run trading:off` stops everything, and `npm test` runs the tests.

## Known limits

- Prices come from the free IEX feed, which covers part of US trading.
- Loss limits are checked every five minutes, so a sudden fall can go past 3% before the sale.
- AI cost is valued at list prices; on Google's free plan the bill is lower.
