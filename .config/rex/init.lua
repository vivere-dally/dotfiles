-- Splits stay on the default shift+cmd+arrows.
rex.unbind("cmd+d", "pane.split.right")
rex.unbind("shift+cmd+d", "pane.split.down")

rex.bind("cmd+h", "pane.focus", { direction = "left" })
rex.bind("cmd+j", "pane.focus", { direction = "down" })
rex.bind("cmd+k", "pane.focus", { direction = "up" })
rex.bind("cmd+l", "pane.focus", { direction = "right" })
rex.bind("shift+cmd+k", "session.switch")

rex.bind("cmd+z", "pane.zoom")
rex.bind("shift+cmd+r", "client.config.reload")

-- Rex.app keeps the theme and the terminal font as app settings, which init.lua cannot set
-- while it loads. Run this action one time from the command palette on each Mac.
rex.action{
  name = "apply_alacritty_look",
  title = "Apply the Alacritty Theme and Font",
  run = function()
    rex.client.queue("client.setting.interface.appearance.scheme", { value = "dark" })
    rex.client.queue("client.theme.import", {
      path = os.getenv("HOME") .. "/.config/rex/themes/gruvbox_material_medium_dark",
    })
    rex.client.queue("client.setting.terminal.typography.font", { value = "JetBrainsMonoNL Nerd Font" })
    rex.client.queue("client.setting.terminal.typography.style", { value = "Regular" })
    rex.client.queue("client.setting.terminal.typography.size", { value = 18 })
  end,
}

local home = os.getenv("HOME")

local function notify(text)
  rex.exec({ "osascript", "-e", ("display notification %q with title \"Rex\""):format(text) }, { timeout = 5 })
end

-- Keep the Mac awake with caffeinate. The process outlives the action, thus its pid goes into a
-- file, and the toggle stops only a process that is still caffeinate.
local CAFFEINATE_PID = home .. "/.cache/rex/caffeinate.pid"

local function caffeinate_pid()
  local f = io.open(CAFFEINATE_PID)
  if f == nil then return nil end
  local pid = tonumber(f:read("*l") or "")
  f:close()
  if pid == nil then return nil end
  local r = rex.exec({ "ps", "-p", tostring(pid), "-o", "comm=" }, { timeout = 5 })
  if r ~= nil and r.ok and r.stdout:match("caffeinate%s*$") then return pid end
  return nil
end

rex.action{
  name = "caffeinate_toggle",
  title = "Caffeinate: Keep the Mac Awake (Toggle)",
  keywords = "sleep awake caffeinate",
  args = { display = "boolean?" },
  run = function(ctx, args)
    local pid = caffeinate_pid()
    if pid ~= nil then
      rex.exec({ "kill", tostring(pid) }, { timeout = 5 })
      os.remove(CAFFEINATE_PID)
      notify("Caffeinate off: the Mac can sleep.")
      return { caffeinate = "off" }
    end
    rex.exec({ "mkdir", "-p", home .. "/.cache/rex" }, { timeout = 5 })
    local f = assert(io.open(CAFFEINATE_PID, "w"))
    -- -i keeps the system awake. -d also keeps the display on.
    local h, err = rex.exec.start({ "caffeinate", args.display and "-di" or "-i" }, { detach = true })
    if h == nil then
      f:close()
      os.remove(CAFFEINATE_PID)
      error(err, 0)
    end
    f:write(tostring(h.pid), "\n")
    f:close()
    notify("Caffeinate on: the Mac stays awake.")
    return { caffeinate = "on" }
  end,
}
rex.bind("alt+cmd+c", "caffeinate_toggle")

-- The account limits of each AI subscription, from `llm-usage limits` of the dotfiles.
local LLM_USAGE = home .. "/.local/bin/llm-usage"

rex.action{
  name = "ai_usage",
  title = "AI Usage: Subscription Limits",
  keywords = "claude glm zai agy quota limits",
  run = function(ctx, args)
    local r, err = rex.exec({ LLM_USAGE, "limits", "--json" }, { timeout = 25 })
    if r == nil then error(err, 0) end
    if not r.ok then error(r.stderr, 0) end
    local items = {}
    for _, row in ipairs(rex.json.decode(r.stdout)) do
      if #row.windows == 0 then
        items[#items + 1] = { id = row.provider, title = row.provider, subtitle = row.error or row.note or "no quota data", icon = "server", detail = "—" }
      end
      for i, w in ipairs(row.windows) do
        items[#items + 1] = {
          id = row.provider .. ":" .. i,
          title = row.provider .. " · " .. w.label,
          subtitle = w.resetsIn,
          icon = "clock",
          detail = ("%d%%"):format(math.floor(w.utilization + 0.5)),
        }
      end
    end
    rex.ui.pick{ title = "AI subscription limits", placeholder = "Filter", items = items }
  end,
}
rex.bind("alt+cmd+u", "ai_usage")

-- The same limits in a floating pane that refreshes each minute. Ctrl-C closes it.
rex.action{
  name = "ai_usage_pane",
  title = "AI Usage: Open the Limits Pane",
  keywords = "claude glm zai agy quota limits",
  run = function(ctx, args)
    local _, err = rex.session.new_layer{
      bounds = { 0.5, 0.05, 0.48, 0.3 },
      layout = rex.layout.block{
        flavor = "com.superlogical.terminal.shell",
        options = { command = { LLM_USAGE, "limits", "--watch", "60" }, shell = "none" },
      },
      focus = true,
    }
    if err ~= nil then error(err, 0) end
  end,
}
rex.bind("shift+alt+cmd+u", "ai_usage_pane")
