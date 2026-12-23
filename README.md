# Bambu Lab A1 LAN MCP

Use an MCP client to check a **Bambu Lab A1**, view its camera, slice models locally, and manage prints without a Bambu Cloud account. The client launches the server over **stdio**. The server talks to one configured printer over the local network using MQTT and FTPS.

This project wraps [bambu-printer-mcp](https://github.com/DMontgomery40/bambu-printer-mcp) with an A1-specific tool list. Tool calls cannot change the printer address, credentials, model, or connection route. **The A1 Mini is not supported.**

## Quick start

You need Node.js **22.12 or newer**, npm, and an MCP client that supports stdio. Install Bambu Studio or OrcaSlicer with A1 profiles if you want to slice locally. You can inspect models and prepared print files without a slicer.

### 1. Install

Clone the repository and run these commands from its root:

```sh
npm ci --prefix a1-lan-mcp
cp -n a1-lan-mcp/printer.env.example printer.env
chmod 600 printer.env
```

The last two commands are for macOS and Linux. On Windows, copy [printer.env.example](a1-lan-mcp/printer.env.example) to `printer.env` in the repository root and restrict access to your account.

### 2. Configure the printer

On the A1, enable **LAN Only Mode** and, if required by your firmware for direct printing, **Developer Mode**. Connect the computer and printer to the same trusted network.

Fill in `printer.env` using values from the printer:

| Variable | Value |
| --- | --- |
| `PRINTER_HOST` | Private IPv4 address from **Settings → WLAN**. Use an address, not a URL or hostname. |
| `BAMBU_SERIAL` | Full A1 serial number from **Settings → Device**. |
| `BAMBU_TOKEN` | LAN access code from **Settings → WLAN**, not a cloud password. |

For slicing, `SLICER_TYPE` defaults to `bambustudio`. Other supported values are `orcaslicer` and `orcaslicer-bambulab`. Set `SLICER_PATH` to the local executable and `BAMBU_PROFILES_ROOT` to the profiles directory only if automatic detection fails.

**Keep `printer.env` private.** Git ignores it. Do not put the access code in chat, tool arguments, or a shared client configuration.

### 3. Connect your MCP client

Merge this entry into your client's MCP settings. Set the server's working directory to the repository root so both relative paths resolve.

```json
{
  "mcpServers": {
    "a1-lan": {
      "command": "node",
      "args": ["a1-lan-mcp/server.js"],
      "env": { "A1_ENV_FILE": "printer.env" }
    }
  }
}
```

If the client starts elsewhere, use absolute paths for the script and `A1_ENV_FILE` in your **local** settings. Restart the server after changing settings.

Alternatively, use [a1-lan.json](a1-lan.json) and supply all three required variables through the client's environment. No credentials file is loaded automatically. When `A1_ENV_FILE` is set, the server reads printer and slicer settings from that file only.

### 4. Verify without starting a print

Ask your MCP client:

> Run `a1_info` and `counterpart_self_check`. Show the configured model, connection route, and slicer availability. Do not contact the printer.

With valid configuration, these checks work even when the printer is off. Expect `model: a1`, `mode: lan_mqtt_ftps`, and `type: lan`. This verifies configuration, **not** the access code or live connectivity. Once the printer is on, use `get_printer_status` to check the connection.

## Using the tools

| Task | Tools |
| --- | --- |
| Check local setup | `a1_info`, `counterpart_self_check` |
| Check the printer | `get_printer_status`, `get_printer_filaments`, `list_printer_files`, `camera_snapshot` |
| Inspect models and plates | `get_stl_info`, `list_3mf_plates`, `list_3mf_plate_objects`, `inspect_print_file` |
| Prepare a job | `slice_stl`, `resolve_3mf_ams_slots` |
| Monitor a print | `counterpart_print_progress`, `counterpart_print_record`, `counterpart_print_assess` |
| Control the printer | `print_3mf`, `pause_print`, `resume_print`, `cancel_print`, `set_light`, `set_print_speed` |

Example requests:

- “Check the dimensions of this STL and slice two copies for the A1. Show any warnings. Don't print.”
- “Inspect the first plate of this sliced 3MF and report its estimated time and filament use.”
- “Show the current layer and a camera snapshot so I can check bed adhesion.”

Use absolute local paths for model files. `slice_stl` returns a temporary file; copy it before closing the server if you want to keep it. `print_3mf` can slice an unsliced project and start the print in **one call**. Use `slice_stl` first if you want to review the result.

## Print safety

All six printer controls require `confirm: true`. This flag is a tool argument, not proof of human approval. Configure your client to ask before running those tools. Check the build plate, nozzle, and filament before starting a job.

If a print request times out, check printer status before retrying. A rising layer counter does not prove that material is being deposited; check the camera or inspect the bed directly.
