rex.bind("ctrl+t>ctrl+t", "pane.send_key", { key = "ctrl+t" })

rex.bind("ctrl+t>right", "pane.split", { direction = "right" })
rex.bind("ctrl+t>down", "pane.split", { direction = "down" })
rex.bind("ctrl+t>z", "pane.zoom")

rex.bind("ctrl+t>h", "pane.focus", { direction = "left" })
rex.bind("ctrl+t>j", "pane.focus", { direction = "down" })
rex.bind("ctrl+t>k", "pane.focus", { direction = "up" })
rex.bind("ctrl+t>l", "pane.focus", { direction = "right" })

-- tmux `bind -r` keys repeat on a timer; Rex has none, so ctrl+t>r enters a mode where they repeat.
rex.mode("repeat", { exclusive = true })
rex.bind("ctrl+t>r", "client.mode.enter", { name = "repeat" })
rex.bind("repeat/enter", "client.mode.exit")
rex.bind("repeat/escape", "client.mode.exit")
rex.bind("repeat/h", "pane.focus", { direction = "left" })
rex.bind("repeat/j", "pane.focus", { direction = "down" })
rex.bind("repeat/k", "pane.focus", { direction = "up" })
rex.bind("repeat/l", "pane.focus", { direction = "right" })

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
