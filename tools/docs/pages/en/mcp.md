# AI interface (MCP)

Sketchyard can be used by an AI client such as Claude Code over the Model Context Protocol (MCP). The AI can read your devices and projects, and if you allow it, change files and build. Flashing is never done by the AI alone: it can only ask, and you allow or reject each flash in the Sketchyard interface.

The interface is **off** by default.

## Switching it on

1. Sketchyard → **Settings** → **AI interface (MCP)** → tick **AI interface on**.
2. Choose what the AI may do:
   - **Allow changing files and building** – the tools `write_file`, `build` and `build_status`.
   - **Allow flash requests** – the tools `request_flash` and `flash_status`. Each request appears as a banner at the top of Sketchyard with **Allow** and **Reject** and expires after 10 minutes. Protected devices are never flashed this way.
   - **Allow creating devices** – the tools `import_project`, `set_definition`, `assign_discovered`, `import_library`, `list_secrets` and `list_discovered`. Deleting is only possible in the interface.
3. **Create key** and copy it right away – it is shown only once. Sketchyard keeps only a fingerprint of it. **New key** makes the old one invalid at once.

Without a key the interface stays closed.

## Address

**Home Assistant app:** the browser reaches Sketchyard through Home Assistant (ingress); an AI client needs its own port. In Home Assistant → Settings → Apps → Sketchyard → **Configuration** enter a free port at `mcp_port` (e.g. `6063`) and restart the app. The address is then `http://<home-assistant>:6063/mcp`.

**Docker:** `http://<server>:6062/mcp`. Optionally also on its own port with `SKETCHYARD_MCP_PORT` in `docker-compose.yml`.

**Only in the home network or via VPN** – the connection is not encrypted (http). Do not forward the port in your router.

If the port is already in use, Sketchyard keeps running and shows the error in Settings → AI interface.

## Connecting Claude Code

Settings → AI interface shows the command with the address, for example:

```
claude mcp add --transport http sketchyard http://homeassistant.local:6063/mcp --header "Authorization: Bearer <key>"
```

Without the `claude` command (e.g. only the VS Code extension): paste key and address directly into the Claude Code session, the session sets it up. Or put the shown entry as `.mcp.json` into the project folder.

Then ask, e.g. "Show my Sketchyard devices" or "Why does the build of kitchen-sensor fail?".

## What the AI can do

| Tool | What it does | Switch |
|---|---|---|
| `list_devices` | All devices with project, board, online state and firmware state | – |
| `get_device` | One device: board, options, libraries, device YAML (secrets only by name) | – |
| `list_files`, `read_file` | Files of a project | – |
| `get_pin_table` | Pin table of the device with its check results | – |
| `get_logs` | Recent logs of a device | – |
| `get_watch` | Live values of the variables marked with SY_WATCH ([Watch variables](watch.html)); only the app can write | – |
| `list_libraries` | Installed Arduino libraries | – |
| `write_file` | Change or create a file in a project | Changing files and building |
| `build`, `build_status` | Build the firmware (one build at a time) and show the result | Changing files and building |
| `request_flash`, `flash_status` | Ask to flash the last built firmware | Flash requests |
| `import_project` | Import a sketch as a new project (ZIP or files), like "Import sketch" | Creating devices |
| `set_definition` | Create a device or replace its definition (device YAML) – never flashes | Creating devices |
| `list_discovered`, `assign_discovered` | Assign a device found in the network – writes only OTA address and port | Creating devices |
| `import_library` | Add an own library as ZIP | Creating devices |
| `list_secrets` | Names of the secrets (never values) | Creating devices |

The AI does not install libraries from the library manager itself; naming them as `Name@Version` in the definition is enough. If one is missing, the build result says so: install it in Sketchyard → Libraries.

## Secrets and protection

- `secrets.yaml` cannot be read or written through the interface. Secret values in other files and logs are hidden (`••••`).
- `write_file` refuses content with the value of one of your secrets or with something that looks like a key or token – use the secret name instead (`!secret`, `SECRET_…`).
- After 5 wrong keys from one address, the app accepts no more wrong keys from there for 5 minutes. The right key always gets through – also behind a reverse proxy, where all requests come from the same address.
- Refused when creating: `secrets.yaml` and `secrets.h` in the ZIP, secret values and keys, plain text in password and key fields of the definition (only `!secret name`), library folders (`dir:`) and unknown package indexes in `sketch.yaml`, Git libraries (`git:`) other than `https://` on github.com, gitlab.com and codeberg.org, removing the protection. If the AI replaces the definition of a protected device, the result says so.
- **Activity** in Settings → AI interface lists each call (time, tool, device or file, ok) – without contents.
