# Theia + opencode

A desktop IDE built on [Eclipse Theia](https://theia-ide.org) 1.78.1, with [opencode](https://opencode.ai) as its chat agent. It uses your installed `opencode`, with your providers and configuration.

## Set up

You need Node.js 24 or newer, Python 3, a C++ compiler, and `opencode` on your PATH. On openSUSE, also install:

```sh
sudo zypper install libxkbfile-devel libsecret-devel
```

Then:

```sh
npm install
npm run download:plugins   # language support and Git, as VS Code extensions
npm run build
npm start                  # or: npm start -- /path/to/a/project
```

## Use

- opencode starts when you open a folder and trust it.
- Mention files as `@src/file.ts` or `@src/file.ts#10-20`. **Ctrl+Alt+K** in an editor adds the current file or selection.
- Type `/` for opencode's commands and skills.
- Click the model name in the status bar to change the model. **opencode: Select Effort** is in the command palette (F1).
- opencode's own configuration decides what needs your permission. To be asked before every edit and command, add this to `opencode.json`:

  ```json
  { "permission": { "edit": "ask", "bash": "ask" } }
  ```

- Open files are saved before each message, because opencode reads them from disk.
- If `opencode` is not on the PATH, set `opencode.executablePath` in your user settings.

## Layout

- `apps/desktop`: the Electron app, which is a list of Theia packages and some configuration
- `extensions/opencode`: the chat agent
  - `src/node`: runs `opencode acp` and speaks the [Agent Client Protocol](https://agentclientprotocol.com) with it
  - `src/browser`: the chat agent, its tool cards and commands
  - `src/common`: shared types, and logic without a UI

After changing the extension, run `npm run build`. `npm test` runs its tests against a fake agent, so they use no model quota.

## License

`EPL-2.0 OR GPL-2.0-only WITH Classpath-exception-2.0`, the same as Theia. See `LICENSE-EPL` and `LICENSE-GPL-2.0-ONLY-CLASSPATH-EXCEPTION`.
