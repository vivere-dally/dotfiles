# dotfiles

## Install

Run the bootstrap script after you clone the repository:

```sh
scripts/bootstrap.sh
```

The script works on macOS and Linux. It installs the system packages needed to build Python, installs Homebrew when needed, and then installs or updates these tools:

- Stow, Neovim, Tree-sitter, jq, pyenv, uv, Zsh, fzf, ripgrep, fd, lazygit, and tmux
- The latest stable Go toolchain, gopls, Delve, golangci-lint, goimports, and templ
- The latest stable Alacritty release on macOS and Linux
- nvm with the latest Node.js LTS release
- The latest stable CPython release through pyenv. Python does not have an LTS channel.
- The latest Bun release in the nvm-managed Node.js installation
- The latest Pi release from its official npm package
- Oh My Zsh, zsh-autosuggestions, and zsh-syntax-highlighting

Linux installations also get wl-clipboard. The script removes the unsupported npm Tree-sitter CLI when it is present. It compiles the Alacritty terminfo entries into `~/.terminfo` and links the dotfiles. It installs TPM and the configured tmux plugins. It also restores the locked Neovim plugin revisions and verifies the configured parsers and Mason tools. You can run it again after a pull.

`~/.config/environment.d/` holds the environment of each program, for example the editor. systemd reads it on Linux. On macOS, the script installs a launch agent that loads it into launchd at each login. Zsh also reads it, thus a shell over SSH gets it. After a change to this folder on macOS, run `scripts/environment.darwin.sh`, then start each open program again.

The Go build cache has no size limit. On macOS, the script installs a launch agent that runs `scripts/go-cache-trim.sh` at each login and each hour. The script deletes the least recently used entries until the cache holds a maximum of 20 GiB. To change the limit, edit `MAX_BYTES` in `scripts/go-cache-trim.darwin.sh`, then run that script.

On macOS, the script also installs a launch agent that runs `scripts/disk-alert.sh` every 5 minutes. If the disk is 95% full or more, the script sends a notification. While the disk stays full, it sends the notification again each hour. To change the limit, edit `MAX_PERCENT` in `scripts/disk-alert.darwin.sh`, then run that script.

To connect to a Mac over the network when nobody uses it, run `scripts/always-on.darwin.sh` one time. The script uses `sudo pmset`. On AC power, the system does not go to idle sleep, but the display sleeps. After a power failure, the Mac starts again. The settings stay after a restart. The bootstrap script does not run this script, because a laptop on a charger must sleep.

## Neovim

The configuration requires Neovim 0.12 or later and Tree-sitter CLI 0.26.1 or later. The bootstrap script installs them and installs the plugins from `nvim-pack-lock.json` without a confirmation prompt.

Use these commands for plugin maintenance:

- `:PackUpdate` fetches updates and opens a review buffer. Write that buffer to apply the updates.
- `:PackRestore` moves installed plugins to the revisions in the lock file. Run it after a pull changes `nvim-pack-lock.json`.
- `:PackClean` removes plugins that the configuration no longer names. Run it only after a start with no plugin group error.

Run `:checkhealth vim.pack` when an installation stops. An interrupted clone can leave a partial plugin directory. Delete only the directory that the health report names, then start Neovim again.

## Pi

The bootstrap script installs Pi, the managed extensions, and the reviewed packages. Start Pi with `pi`. Run `/login` and select `OpenAI Codex` one time. Use `/model` to select the model. Pi keeps the account and model choice in its live settings.

## LLM usage

Run `llm-usage` to show daily token use and estimated API cost for Claude Code, Codex, OpenCode, and pi. The command reads the local data of each harness and uses the offline pricing data from ccusage.

Pass ccusage commands and options after the wrapper name:

```sh
llm-usage monthly
llm-usage session
llm-usage codex daily
llm-usage daily --since 20260901 --json
```

In Neovim, `:LlmUsage` opens the daily report in a floating window. Pass the same arguments to the command, for example `:LlmUsage codex monthly`. Use `r` to refresh the report and `q` to close it.

`:LlmUsageDashboard` opens the Claude dashboard for the last five hours. Give a different window as an argument:

```vim
:LlmUsageDashboard 12
:LlmUsageDashboard claude 24
```

The dashboard shows the account limit windows from the existing Claude Code OAuth login. It also groups local tokens by project, model, and reasoning level. Project bars show shares of local token volume because Anthropic does not return project quota use.

The account bars use Anthropic's undocumented, read-only OAuth usage endpoint. If Anthropic changes the endpoint, the dashboard shows an error. Run `/login` in Claude Code if the dashboard cannot find the OAuth login.

The wrapper pins ccusage. The first run downloads that version through `npx`. Later runs use the npm cache.
