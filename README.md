# fair-split

Feature flags and A/B experiments, with a results page that will not declare a winner it cannot back up.

It decides who sees which version, records what they did, and answers one question: ship it, don't, or keep waiting. Most of the work is in the "don't" cases, because that is where home-made A/B tests go wrong.

![Results page: more orders, but less margin per visitor, so the verdict is "Do not ship"](docs/results.png)

## Run it

Node 22.18 or later. No accounts, no database server.

```bash
npm install
npm run dev        # http://localhost:5215, with four made-up experiments
npm test           # unit, property and API tests
npm run e2e        # browser tests, desktop and phone (first: npx playwright install chromium)
npm run peeking    # the simulation below, in the terminal
```

Data lives in memory. Set `DB=fair-split.db` to keep it in a file.

## Four experiments, four answers

The demo data is synthetic. It goes through the same code as real traffic: create, start, assign, ingest.

| Experiment | What the raw numbers say | Verdict |
| --- | --- | --- |
| Video on the product page | More people add to cart | **Ship it** |
| Free shipping from $50 | Orders up 2.5 points | **Do not ship**: margin per visitor fell by $0.41 |
| Wording of the buy button | "Significant" on days 5, 7 and 9 | **No difference worth having**: both groups behave the same, and the early wins were noise |
| Cart bar on phones | Treatment ahead | **Do not read the results**: 9% of the treatment group is missing |

I picked the random seed of the third one on purpose, so that the false alarms show up in the demo. How often they happen without picking is the next section.

## Why checking every day is a problem

A classic 95% test is right 95% of the time if you look once. People look every morning and stop when it says "significant".

2,000 simulated experiments, 20 daily checks, 500 new users per group per day, 10% baseline:

| | Classic test, checked daily | Classic test, one check at the end | Sequential test, checked daily |
| --- | ---: | ---: | ---: |
| No real effect: false winners | 25.0% | 5.3% | 1.3% |
| Real effect of +1.5 points: found | 95.8% | 92.8% | 73.1% |

The second row is the price. The sequential test needs more data to find the same effect, and the Peeking page in the app shows both sides.

## Design decisions

**Verdicts use an interval that stays valid however often you look.** It is the mixture sequential probability ratio test, about ten lines in [`stats.ts`](src/core/stats.ts). Its one setting comes from the smallest effect worth having, which you must state when you create the experiment.

**The size of the groups is checked before anything else.** If a 50/50 split comes out 53/47 on 14,000 people, users are going missing, and usually not at random. The results are then hidden behind a click.

**Guardrails can veto a win.** Each has a tolerance. A win ships only when the interval shows every guardrail is inside its tolerance, not merely that no harm has been proven.

**Who is in and which version they get use separate hashes.** With one shared hash, the first 10% of traffic would all land in the same group. Assignment is MurmurHash3 of the experiment key and the user id, so nothing is stored and raising traffic never moves anybody.

**Things that would corrupt a running experiment are not possible.** Traffic can only go up, the split cannot change, a stopped experiment cannot restart, and keys cannot be reused.

**Deciding is not seeing.** An exposure is logged when the component is on the page, not when the flag is read. Only events after a user's first exposure count.

**The server does not trust the client.** It repeats the assignment and refuses an exposure with the wrong version. Event ids make retries safe, and timestamps are corrected for phones with a wrong clock.

**A broken flag service does not break the page.** After one second everybody gets the control, and nobody is logged. Once a version has been shown it does not change until the page is loaded again.

**You can overrule the verdict, but not silently.** Shipping without a win needs a written reason, which is kept in the history next to what the data said at the time.

## In a React app

```tsx
const client = new SplitClient({ userId, attributes: { device: 'phone' } })

<SplitProvider client={client} loading={<Skeleton />}><App /></SplitProvider>

const arm = useArm('free-shipping-50')   // 'control' or 'treatment', and logs the exposure
client.track('order')                    // queued, sent in batches, retried
```

The demo shop uses exactly this. `/shop?force=treatment` shows one version without counting you.

## How it was tested

- 78 Vitest tests. Property tests (fast-check) cover stable assignment, ramping, the link between interval and p-value, and the running totals against a plain recount. The hash is checked against published vectors.
- One test runs the simulation and fails if the sequential test's false alarms reach 5%.
- One test loses the server's answer after it has stored a batch, and checks that the retry counts nobody twice.
- 8 Playwright tests on desktop and phone sizes, with axe accessibility checks in light and dark.
- I broke the code on purpose in 20 places (shared hash, narrower interval, ignored guardrail direction, double exposures and so on). The unit tests caught all 20.

## Limits

- It has only seen synthetic data and one person clicking through a demo shop.
- There is no sign-in. Anyone who can reach the server can start and stop experiments and send events.
- The server refuses a wrong version, but it does not check audience rules: those depend on attributes only the browser knows.
- Exactly two versions per experiment. Three or more need a correction for multiple comparisons.
- Each metric has its own 5% error rate, so many guardrails mean more false vetoes. The split check is a classic test that runs on every page load; its stricter threshold (0.001) softens that but does not remove it.
- The sequential test relies on the normal approximation. It stays silent below 200 users and 20 active users per group, but a metric with rare, huge values would need more care.
- A visitor who changes device or clears storage counts as a new person.
- Results are computed from raw rows on each request. That is quick for the demo's 70,000 people, and would need daily rollups for millions.
