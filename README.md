# Monad Validators

[Explore mainnet](https://monad-validators.vercel.app/mainnet) (chain 143) · [Explore testnet](https://monad-validators.vercel.app/testnet) (chain 10143) · [JSON API](https://monad-validators.vercel.app/mainnet/api) · [RPC status](https://gabbe-x.github.io/monad-rpc-monitor/)

The explorer combines live data from the [Monad staking precompile](https://docs.monad.xyz/reference/staking/api) at `0x…1000` with public validator metadata and a rolling record of block production. It uses public RPCs and stores history as JSON on the repository’s [data branch](https://github.com/Gabbe-x/monad-validators/tree/data).

## For operators

- **Validators** lists registered validators, current voting weight, commission and production. Search by exact ID (`97` or `#97`), name or auth address. Export the visible rows in their current sort order as CSV. Click an auth address to inspect its delegations.
- **Check last 60 blocks** on the overview or epoch page reads recent proposals independently of the scheduled history. It shows the observed count, UTC time, proposer and links to the block and validator. Refresh on demand.
- **Validator details** shows on-chain keys, flags, stake, a seven-day hourly chart, epoch totals and a paginated sample of delegators. Use the pointer or arrow keys to inspect an hour. Gaps in the line indicate missing observations.
- **Epochs** shows the next boundary estimate, candidates, and the most recent 30 observed epochs. Joining and leaving validators are shown once the next set has been determined.
- **Delegator lookup** shows active and pending stake, rewards and withdrawal request IDs 0–255 for each validator returned by `getDelegations`. Fully exited validators may be absent from that list. The request’s activation epoch is `withdrawEpoch`. The [withdrawal delay](https://docs.monad.xyz/monad-arch/consensus/staking) is applied to obtain `claimableEpoch`.
- **API** provides `/api/<network>/validators`, `/validator/<id>`, `/epoch`, `/delegator/<address>` and `/blocks` under the same network prefix. The blocks endpoint shows the latest 60 proposals. The explorer uses MON and percentages for display. Raw on-chain amounts are wei strings.

API failures return JSON. A 400 indicates an invalid argument and 404 an unknown resource. For a 503, wait for the `Retry-After` interval before retrying. Error responses are uncached.

## How to read the data

**Live state.** The app reads the epoch, sets and stakes at one pinned block. A warm server coalesces requests for 20 seconds for live proposals, 30 seconds for delegator views and 60 seconds for overviews, validators and epoch pages. Public JSON responses also carry a shared cache lifetime. Check `head.timestamp` for the chain observation time.

The mainnet client prefers archive providers for historical calls. It excludes the foundation gateways designated for basic usage in the [mainnet network guide](https://docs.monad.xyz/developer-essentials/network-information). Public gateways can throttle traffic. Each collector worker is paced to five log queries per second, with at most three workers per network.

**Active set.** At the boundary the contract saves the current consensus view in the snapshot and prepares the next one. During the delay the snapshot still determines rewards. The app follows [the contract’s this_epoch_view](https://github.com/category-labs/monad/blob/main/category/execution/monad/staking/staking_contract.hpp) for active stake and membership. Outside the delay, `inNextSet` is null. The raw snapshot then belongs to a previous epoch.

**Production.** The collector reads [ValidatorRewarded](https://docs.monad.xyz/reference/staking/api#validatorrewarded) logs in ranges of up to 100 blocks. The [system sender](https://github.com/category-labs/monad/blob/main/category/execution/monad/system_sender.hpp) filter excludes external rewards. Each observation carries a block time, epoch and validator ID. Isolated holes are checked against `getProposerValId` and `getEpoch`. Newly observed epochs get their own active stake snapshots.

**Expected blocks.** For each epoch in a window, multiply the observed block count by the validator’s share of active stake. Add these expectations across epochs. When epoch weights or the breakdown of older observations are missing, the current share is used. Short samples are noisy. Missing blocks contribute to neither actual nor expected totals.

**Coverage.** A scheduled [GitHub Actions workflow](https://github.com/Gabbe-x/monad-validators/actions/workflows/collect.yml) requests an update every ten minutes. Actual runs can be hours apart. The app checks published history every two minutes per warm server. It marks observations older than 30 minutes as delayed. The 24 bars show the current UTC hour and 23 preceding hours. A colored bar means at least one sample. Its height reflects the relative count. An empty hour has no measurements.

- `history.lastObservedAt` is the latest sampled block time in Unix seconds. `history.updatedAt` is the collector’s write time. Either may lag the live chain head.
- `history.blocks24h` counts observed blocks. Validator counts are null when there are no observations in the window. Rolling totals use hourly buckets plus available five-minute buckets at the leading edge for 1h and 24h. They omit the oldest partial bucket. The 7d window uses hourly resolution.
- Each published file contains seven days of hourly buckets, 25 hours of five-minute buckets and [validator registry](https://github.com/monad-developers/validator-info) data checked every six hours. A registry outage preserves known names.
- Epoch tables show up to 30 entries. The collector also keeps the stake snapshots for all epochs referenced by the hourly buckets so the seven-day expectation uses the weights from the entire window.
- `scan.gaps` lists known unobserved block ranges, inclusive. `scan.blocksScanned` counts new blocks within the primary window. `scan.repairedBlocks` counts older observations added in the same run. A delayed or partial run leaves unprocessed heights eligible for repair.

## Development

Use Node.js 22 and npm.

```bash
npm ci
npm test
npm run lint
npx tsc --noEmit
npm run build
npm run dev
```

Open [localhost:3000](http://localhost:3000). Tests use local fixtures. To build your own history, run these commands from the repository root.

```bash
npx tsx collector/collect.ts mainnet --in data --out data --max-blocks 2000
npx tsx collector/collect.ts testnet --in data --out data --max-blocks 2000
python3 -m http.server 8971 --bind 127.0.0.1 --directory data
```

Start the app in a second terminal with `HISTORY_BASE_URL=http://127.0.0.1:8971 npm run dev`. Reusing the same input directory makes scans incremental. `--to BLOCK` pins a test run to a specific head. A head older than the stored one is rejected.

`--max-blocks` sets the primary window (6,000 by default, 20,000 in the workflow). `--repair-blocks N` permits up to N extra observations of known gaps, newest first. Repair defaults to 0 locally and 150,000 in Actions. The collector limits concurrent requests and reserves time to publish a partial result within the workflow’s 11-minute step limit. The workflow retains the previous file if one network fails. Check the per-network log and observation timestamps after a run.

## Deployment

1. Import the repository in Vercel using the Next.js preset. The existing `vercel.json` excludes the data branch.
2. Enable **Collect history** in GitHub Actions. It uses the repository’s built-in `GITHUB_TOKEN` to publish a single replacement commit on `data`. Use **Run workflow** to request a refresh.
3. For a fork, set `GITHUB_DISPATCH_REPO` to the new repository or provide `HISTORY_BASE_URL`.

| Optional variable | Purpose |
| --- | --- |
| `HISTORY_BASE_URL` | Base URL for the JSON files. By default the server resolves the commit SHA of the data branch and uses the branch URL as a fallback. |
| `NEXT_PUBLIC_SITE_URL` | Canonical URL for site metadata. |
| `GITHUB_DISPATCH_TOKEN` | Server-only, fine-grained token scoped to this repository with Actions write and Contents read. When configured, a visit can request a collector run after 12 minutes without an update. |
| `GITHUB_DISPATCH_REPO` | History and dispatch repository. Defaults to `Gabbe-x/monad-validators`. |

## License

MIT
