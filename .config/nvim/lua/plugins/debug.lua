local pack = require('pack')
local gh = pack.gh

pack.add({
  gh('mfussenegger/nvim-dap'),
  {
    src = gh('igorlfs/nvim-dap-view'),
    version = vim.version.range('1.*'),
  },
  gh('leoluz/nvim-dap-go'),
  gh('mfussenegger/nvim-dap-python'),
  gh('stevearc/overseer.nvim'),
})

local dap = require('dap')
local view = require('dap-view')

view.setup({
  -- Debugging is infrequent, so keep the editor layout unchanged until asked.
  auto_toggle = false,
  virtual_text = { enabled = false },
})
require('dap-go').setup()
require('dap-python').setup('uv')

-- Project launch files use preLaunchTask, which nvim-dap does not run itself.
require('overseer').setup({ dap = true })

-- C/C++ debugging via codelldb (installed by Mason)
local codelldb_path = vim.fn.stdpath('data') .. '/mason/packages/codelldb/extension/adapter/codelldb'

dap.adapters.codelldb = {
  type = 'server',
  port = '${port}',
  executable = {
    command = codelldb_path,
    args = { '--port', '${port}' },
  },
}

local function prompt_executable()
  return coroutine.create(function(dap_run_co)
    vim.ui.input({ prompt = 'Path to executable: ', default = vim.fn.getcwd() .. '/' }, function(input)
      coroutine.resume(dap_run_co, input)
    end)
  end)
end

-- DAP wants argv as a list, so split the single input line on whitespace.
local function prompt_args(default)
  return function()
    return coroutine.create(function(dap_run_co)
      vim.ui.input({ prompt = 'Args: ', default = default or '' }, function(input)
        coroutine.resume(dap_run_co, vim.split(input or '', '%s+', { trimempty = true }))
      end)
    end)
  end
end

local c_configurations = {
  {
    name = 'Launch',
    type = 'codelldb',
    request = 'launch',
    program = prompt_executable,
    cwd = '${workspaceFolder}',
    stopOnEntry = false,
  },
  {
    name = 'Launch (with args)',
    type = 'codelldb',
    request = 'launch',
    program = prompt_executable,
    args = prompt_args(),
    cwd = '${workspaceFolder}',
    stopOnEntry = false,
  },
  {
    name = 'Attach to process',
    type = 'codelldb',
    request = 'attach',
    pid = require('dap.utils').pick_process,
    cwd = '${workspaceFolder}',
  },
}

dap.configurations.c = c_configurations
dap.configurations.cpp = c_configurations

-- Zig has no adapter plugin like nvim-dap-go, so each configuration builds its binary first and
-- gives the path to codelldb. A build error aborts the session and shows the compiler output.
local function zig_build(args, cwd)
  local out = vim.system(args, { cwd = cwd, text = true }):wait()
  if out.code == 0 then return true end
  vim.notify(table.concat(args, ' ') .. ' failed:\n' .. (out.stderr or ''), vim.log.levels.ERROR)
  return false
end

local function zig_project_root()
  local build = vim.fs.find('build.zig', { upward = true, path = vim.fs.dirname(vim.api.nvim_buf_get_name(0)) })[1]
  return build and vim.fs.dirname(build) or vim.fn.getcwd()
end

local function zig_program()
  local root = zig_project_root()
  if not zig_build({ 'zig', 'build' }, root) then return dap.ABORT end
  local bin = root .. '/zig-out/bin'
  local programs = vim.fn.glob(bin .. '/*', false, true)
  if #programs == 0 then
    vim.notify('zig build installed no program in ' .. bin, vim.log.levels.ERROR)
    return dap.ABORT
  end
  if #programs == 1 then return programs[1] end
  return coroutine.create(function(dap_run_co)
    vim.ui.select(programs, { prompt = 'Program: ', format_item = vim.fs.basename }, function(choice)
      coroutine.resume(dap_run_co, choice or dap.ABORT)
    end)
  end)
end

-- `zig test` builds the tests of one file. A file that imports a module of build.zig fails to
-- compile here, because only `zig build` gives the module.
local function zig_test_binary(filter)
  local file = vim.api.nvim_buf_get_name(0)
  local dir = vim.fn.stdpath('cache') .. '/zig-test'
  vim.fn.mkdir(dir, 'p')
  local binary = dir .. '/' .. vim.fn.fnamemodify(file, ':t:r')
  local args = { 'zig', 'test', file, '--test-no-exec', '-femit-bin=' .. binary }
  if filter then vim.list_extend(args, { '--test-filter', filter }) end
  return zig_build(args, vim.fs.dirname(file)) and binary or dap.ABORT
end

local function zig_test_at_cursor()
  local line = vim.fn.search([[^\s*test\s\+"]], 'bcnW')
  local name = line > 0 and vim.fn.getline(line):match('^%s*test%s+"(.-)"') or nil
  if not name then
    vim.notify('No test "..." block at or above the cursor', vim.log.levels.ERROR)
    return dap.ABORT
  end
  return zig_test_binary(name)
end

dap.configurations.zig = vim.list_extend({
  {
    name = 'Zig: build and debug the program',
    type = 'codelldb',
    request = 'launch',
    program = zig_program,
    cwd = '${workspaceFolder}',
  },
  {
    name = 'Zig: debug the tests of this file',
    type = 'codelldb',
    request = 'launch',
    program = function()
      return zig_test_binary(nil)
    end,
    cwd = '${workspaceFolder}',
  },
  {
    name = 'Zig: debug the test at the cursor',
    type = 'codelldb',
    request = 'launch',
    program = zig_test_at_cursor,
    cwd = '${workspaceFolder}',
  },
}, vim.deepcopy(c_configurations))

vim.keymap.set('n', '<leader>b', dap.toggle_breakpoint, { desc = 'dap breakpoint' })
-- F6 sits with the other F-key debug maps; <leader>gb is the git branch picker.
vim.keymap.set('n', '<F6>', dap.run_to_cursor, { desc = 'dap run to cursor' })

vim.keymap.set('n', '<leader>?', function()
  view.hover(nil, true)
end, { desc = 'dap value under cursor' })

vim.keymap.set('n', '<F5>', dap.continue, { desc = 'dap continue' })
vim.keymap.set('n', '<F7>', dap.step_into, { desc = 'dap step into' })
vim.keymap.set('n', '<F8>', dap.step_over, { desc = 'dap step over' })
vim.keymap.set('n', '<F9>', dap.step_out, { desc = 'dap step out' })
vim.keymap.set('n', '<F10>', dap.step_back, { desc = 'dap step back' })
vim.keymap.set('n', '<F11>', dap.restart, { desc = 'dap restart' })

vim.keymap.set('n', '<leader>U', function()
  view.toggle(true)
end, { desc = 'toggle debugger ui' })
