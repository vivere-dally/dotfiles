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
