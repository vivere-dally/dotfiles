# Migration from Docker Desktop to OrbStack

- Research date: 2026-12-11. Update: 2026-12-21.
- Machine: Mac mini, Apple M4 Pro, 24 GB of RAM, macOS 27.2.1.
- Docker Desktop 4.79.0 is installed. It does not come from Homebrew. OrbStack is not installed. The Homebrew cask has OrbStack 2.2.5.
- Status: steps 1 to 12 of the plan are done on 2026-12-21. Step 13 stays.
- Method: code search, `docker inspect`, the OrbStack documents, and tests in throwaway OrbStack containers on 2026-12-21.

## Problem

On 2026-12-11 at 16:42, the Mac had no free memory, and Rex stopped its answers. The Docker Desktop VM held 16 GB, and the containers used approximately 2 GB. Docker Desktop does not give the memory back to macOS ([comparison by OrbStack](https://docs.orbstack.dev/compare/docker-desktop)).

OrbStack has a default limit of 8 GB or less ([settings](https://docs.orbstack.dev/settings)). Its release notes say that it returns memory that it does not use ([release notes](https://docs.orbstack.dev/release-notes)). No measurement on this machine confirms this.

## Decision

Migrate with an empty engine. Do not move data from Docker Desktop. Each image comes again from its registry or from a Dockerfile in a repository. No volume holds data that the user keeps (see [Data](#data)). Thus Docker Desktop does not start again.

### Why the automatic migration is not safe now

- This machine uses the containerd image store. The migration can skip the images of that store and give no message. The correction is in the 2.3.0 milestone ([issue 2699](https://github.com/orbstack/orbstack/issues/2699)). On 2026-12-21, the cask still has 2.2.5.
- The migration copies the data ([installation](https://docs.orbstack.dev/install)). On 2026-12-21, `Docker.raw` uses 98 GB, and the disk has 74 GB free.

## What depends on Docker Desktop

| Item | Where | Necessary change |
| --- | --- | --- |
| Credential store | `~/.docker/config.json`, `credsStore: desktop` | Set `osxkeychain`. Then log in to `ghcr.io` again. |
| Docker context | `currentContext: desktop-linux` | Set `orbstack`. |
| Socket in the home directory | `~/.docker/run/docker.sock` | Remove the file if it stays after Docker Desktop stops. `dockerode` selects it before `/var/run/docker.sock`. |
| Command-line tools | `/usr/local/bin` and `~/.docker/cli-plugins` | The links point into `Docker.app`. OrbStack does not replace a tool from a different source ([installation](https://docs.orbstack.dev/install)). Remove the links when Docker Desktop goes. |
| Kubernetes context | `justfile:512` of `cortex` | The recipe accepts only `docker-desktop`. `kubectl` has no context now, thus the recipe does not operate today. |

These clients find the engine without a change:

- The `inflexa` CLI reads the current Docker context (`cli/src/lib/container.ts`, `resolveEngineSocket`).
- `testcontainers` uses `/var/run/docker.sock`. OrbStack moves that link to its own engine if it has administrator access.
- Bell Labs uses only `docker` commands (`bell-labs/lib/clones.ts:127`).
- The SearXNG service of this repository (`compose.yaml`) holds only a cache.

`bench` leaves the socket selection to `dockerode` (`host/src/compose/boot_host.ts:152`). Thus a socket that stays in the home directory breaks `bench`.

## What needs a test

| Item | Where | Risk | Result on 2026-12-21 |
| --- | --- | --- | --- |
| Firewall of the sandbox | `images/sandbox-base/sandbox-entrypoint.sh:110` of `inflexa` | It uses `iptables` with `conntrack`. The OrbStack kernel is different. | Pass. A Debian container installed the same IPv4 and IPv6 rules (`iptables` 1.8.11, `nf_tables` backend), and the rules stopped the egress. |
| Firewall of the provisioner | `images/sandbox-provisioner/egress-allowlist.sh` of `inflexa` | It uses `nftables`. | Pass. `apply_egress_allowlist` let `github.com` through and refused `example.com`. |
| `host.docker.internal` | `nexus` (`.dev/traefik/dynamic.yml`), `cortex`, `bench` | OrbStack can need the Local Network permission of macOS. One user had the failure with the permission also ([issue 2702](https://github.com/orbstack/orbstack/issues/2702)). | Pass for a server on `127.0.0.1` of the Mac. |
| Forgejo runner | `~/repos/codeberg/.runners/docker-compose.yml` | It runs a privileged `docker:dind` container. | Pass. A `docker:dind` container ran an inner container, and the runner registered with Codeberg. |
| Screenshot scripts | `config/e2e/update-screenshots.sh` of `himmel` and `ubb-ta` | They run `linux/amd64` images. A different emulation can change pixels. | Not done. A `linux/amd64` container runs (`uname -m` gives `x86_64`). The pixel comparison needs a build in a repository. |
| File owner on a bind mount | Postgres of `inflexa` on `postgres-dev` | The code says that OrbStack masks the owner (`cli/src/lib/container.ts:682`). | Pass. Postgres 18 started on a bind mount. The container shows the owner `0:0`, and the Mac shows the user. |

## Data

No volume moves. Each volume goes when `Docker.raw` goes. The user lets the databases of the lanes go, thus each lane stack starts with an empty database on OrbStack.

| Volume | Size | Reason to let it go |
| --- | --- | --- |
| `balaur_balaur-pgdata` | 17.5 GB | The user does not keep the data. |
| Volume of the container `inflexa-rickon-stark-bench` | 13.1 GB | The container is stopped. |
| `ubb-ta-catelyn-stark_postgres-data` | 4.9 GB | It holds the database of a lane. |
| `runners_dind-data` | 3.2 GB | The runner pulls its images again. |
| `himmel383-nm` | 1.3 GB | It holds `node_modules`. |
| Volume of the container `ftm-postgres-1` | 1.2 GB | The compose file of `balaur-experiments/ftm` declares no volume, and calls the databases throwaway. |

The `inflexa` stacks keep Postgres in a bind mount below `tmp/`. Those files are on the Mac, thus they do not move.

## License

Commercial use needs a license for each user, and a new installation has a trial of 30 days ([licensing](https://docs.orbstack.dev/licensing)). The price on 2026-12-11 is 8 USD for each user each month ([pricing](https://orbstack.dev/pricing)).

## Plan

CAUTION: Do not run the two engines at the same time. Their VMs together can use all of the memory.

CAUTION: Do not remove `~/.docker`, although the uninstall document of Docker Desktop tells you to remove it. OrbStack keeps its context, its plugins, and the setting of the credential store there.

A step with "(user)" needs the user at the Mac.

1. Install OrbStack with `brew install --cask orbstack`.
2. (user) Start OrbStack, and give it administrator access. Then OrbStack links `/var/run/docker.sock` to its engine.
3. Make sure that `orb config show` gives a `memory_mib` of 8192 or less. If the value is more, run `orb config set memory_mib 8192`.
4. Set `credsStore` to `osxkeychain`, and log in to `ghcr.io`.
5. Make sure that `docker context show` gives `orbstack`.
6. If `~/.docker/run/docker.sock` is there, remove it.
7. Do each test of [What needs a test](#what-needs-a-test). (user) If macOS asks for the Local Network permission, give it.
8. Start the compose projects, and the SearXNG service of this repository.
9. (user) Run `/Applications/Docker.app/Contents/MacOS/uninstall`. This step deletes `Docker.raw`, `~/Library/Group Containers/group.com.docker`, and the links in `/usr/local/bin`. It also deletes the `docker-compose` and `docker-buildx` links of OrbStack in `~/.docker/cli-plugins`.
10. Make the two plugin links again with `ln -s` to `/Applications/OrbStack.app/Contents/MacOS/xbin`. Then restart OrbStack with `orb stop` and `orb start`. The restart makes the links in `/usr/local/bin` again.
11. Remove the `desktop-linux` context. Remove the folders of Docker Desktop features in `~/.docker`: `modules`, `models`, `mutagen`, `run`, `sandboxes`, and `desktop-build`. Make sure that `docker`, `docker compose`, and `docker buildx` come from OrbStack.
12. (user) Move `Docker.app` to the Trash. Remove the `com.docker.socket` launch daemon with `sudo`, because the uninstaller does not remove it.
13. Measure the memory of OrbStack after one day of lanes.

The first start of OrbStack adds a line to `~/.zprofile` that reads `~/.orbstack/shell/init.zsh`. That file puts `~/.orbstack/bin` on the `PATH`. On a Mac without OrbStack, the line does nothing.

## Return to Docker Desktop

1. Stop OrbStack with `orb stop`.
2. Install Docker Desktop, and start it.
3. Run `docker context use desktop-linux`.
4. Set `credsStore` to `desktop`.
5. Pull the images again.

Before step 9 of the plan, `Docker.raw` keeps the old data. After step 9, no data comes back.

## Open questions

- Is the purchase of a license approved?
