import { readFileSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ElicitRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
import manifest from './package.json' with { type: 'json' };

const identity = { name: manifest.name, version: manifest.version };

function printerSettings() {
  // Never mix client credentials with a different printer's settings.
  const file = process.env.A1_ENV_FILE;
  const settings = file ? parseEnv(readFileSync(file, 'utf8')) : process.env;
  for (const key of ['PRINTER_HOST', 'BAMBU_SERIAL', 'BAMBU_TOKEN']) {
    if (!settings[key]?.trim()) throw new Error(`Missing ${key} in ${file ? 'A1_ENV_FILE' : 'client environment'}.`);
  }
  return settings;
}

function printerEnvironment() {
  const settings = printerSettings();
  const host = settings.PRINTER_HOST.trim();
  if (!isIPv4(host) || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)) {
    throw new Error('PRINTER_HOST must be a private LAN IPv4 address.');
  }
  if (settings.BAMBU_MODEL && settings.BAMBU_MODEL.toLowerCase() !== 'a1') throw new Error('Expected a Bambu Lab A1.');
  const slicer = settings.SLICER_TYPE || 'bambustudio';
  if (!['bambustudio', 'orcaslicer', 'orcaslicer-bambulab'].includes(slicer)) throw new Error('A local Bambu Studio or OrcaSlicer is required for slicing.');
  return {
    PRINTER_HOST: host, BAMBU_SERIAL: settings.BAMBU_SERIAL.trim().toUpperCase(), BAMBU_TOKEN: settings.BAMBU_TOKEN,
    BAMBU_MODEL: 'a1', BAMBU_DEFAULT_CONNECTION_MODE: 'lan_mqtt_ftps', BAMBU_DEFAULT_CONNECTION_TYPE: 'lan',
    MCP_TRANSPORT: 'stdio', MCP_HTTP_JSON_RESPONSE: 'true', SLICER_TYPE: slicer,
    ...(settings.SLICER_PATH && { SLICER_PATH: settings.SLICER_PATH }),
    ...(settings.BAMBU_PROFILES_ROOT && { BAMBU_PROFILES_ROOT: settings.BAMBU_PROFILES_ROOT }),
  };
}

// Only these tools and fields cross the client boundary. Keep the backend's field types and safety checks.
const fields = {
  counterpart_self_check: [],
  get_printer_status: [],
  counterpart_print_progress: [],
  counterpart_print_record: ['view', 'job_id', 'list_jobs', 'include_frames', 'frame_format', 'frame_ids'],
  counterpart_print_assess: ['job_id', 'artifact_sha256', 'frame_id', 'image_sha256', 'visibility', 'footprint_visible', 'deposition', 'attempted', 'reference_frame_id', 'reference_visibility', 'reference_empty'],
  get_printer_filaments: ['nozzle_diameter'],
  resolve_3mf_ams_slots: ['three_mf_path', 'plate_index', 'nozzle_diameter'],
  list_printer_files: [],
  camera_snapshot: ['timeout_ms'],
  get_stl_info: ['stl_path'],
  list_3mf_plates: ['three_mf_path', 'include_thumbnails'],
  list_3mf_plate_objects: ['three_mf_path', 'plate_index'],
  inspect_print_file: ['file_path', 'plate_index', 'nozzle_diameters', 'bed_type', 'include_preview'],
  slice_stl: [
    'stl_path', 'slice_plate', 'repetitions', 'orient', 'arrange', 'ensure_on_bed', 'scale', 'rotate', 'rotate_x', 'rotate_y',
    'quality', 'strength', 'layer_height', 'wall_loops', 'sparse_infill_density', 'enable_support', 'support_type',
    'support_threshold_angle', 'nozzle_diameter', 'nozzle_type', 'nozzle_volume_type', 'bed_type', 'slicer_profile',
    'load_filaments', 'filament_colours', 'use_printer_filaments', 'manual_filament_changes', 'pause_at_layers', 'skip_modified_gcodes',
  ],
  print_3mf: [
    'three_mf_path', 'plate_index', 'bed_type', 'nozzle_diameter', 'nozzle_type', 'nozzle_volume_type', 'use_ams', 'ams_slots',
    'auto_match_ams', 'bed_leveling', 'flow_calibration', 'vibration_calibration', 'timelapse', 'pause_at_layers',
  ],
  pause_print: [], resume_print: [], cancel_print: [], set_light: ['light', 'mode'], set_print_speed: ['mode'],
};
const controls = new Set(['print_3mf', 'pause_print', 'resume_print', 'cancel_print', 'set_light', 'set_print_speed']);
const descriptions = {
  camera_snapshot: 'Get a live JPEG from the configured A1 camera.',
  slice_stl: 'Slice a local STL or 3MF for the A1. Returns a temporary file path and slicer warnings. Does not print.',
  print_3mf: 'Start one plate of a local 3MF on the A1 over LAN. Unsliced projects are sliced locally first. Verify bed clearance and filament before confirming.',
};

function toolCatalog(available) {
  const catalog = new Map();
  const validator = new AjvJsonSchemaValidator();
  for (const [name, keys] of Object.entries(fields)) {
    const tool = available.find(item => item.name === name);
    const original = tool.inputSchema;
    const properties = Object.fromEntries(keys.map(key => [key, original.properties[key]]));
    const required = (original.required ?? []).filter(key => key !== 'bambu_model');
    if (controls.has(name)) {
      properties.confirm = { type: 'boolean', const: true, description: 'Set true only after the user explicitly requests this action.' };
      required.push('confirm');
    }
    const inputSchema = { type: 'object', properties, required, additionalProperties: false };
    const definition = { ...tool, description: descriptions[name] ?? tool.description, inputSchema };
    catalog.set(name, { definition, validate: validator.getValidator(inputSchema), model: !!original.properties.bambu_model });
  }
  return catalog;
}

async function configuration(backend, serial) {
  const setup = await backend.callTool({ name: 'counterpart_setup_fields', arguments: { serial } });
  const route = await backend.callTool({ name: 'counterpart_print_route', arguments: {} });
  const { model, slicer } = setup.structuredContent ?? {};
  const { mode, type } = route.structuredContent ?? {};
  if (model !== 'a1') throw new Error('BAMBU_SERIAL must identify a Bambu Lab A1, not an A1 Mini or another model.');
  if (mode !== 'lan_mqtt_ftps' || type !== 'lan') throw new Error('Direct LAN route unavailable.');
  return { model, mode, type, slicer: slicer.type, slicer_found: slicer.found, profiles_found: slicer.profilesFound };
}

const infoTool = {
  name: 'a1_info', description: 'Check A1 configuration, direct LAN route and local slicer without contacting the printer.',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true, openWorldHint: false },
};

function registerTools(server, backend, catalog, info) {
  const tools = [infoTool, ...Array.from(catalog.values(), item => item.definition)];
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
  server.setRequestHandler(CallToolRequestSchema, async ({ params }, extra) => {
    const { name, arguments: args = {} } = params;
    if (name === infoTool.name && !Object.keys(args).length) {
      return { content: [{ type: 'text', text: JSON.stringify(info) }], structuredContent: info };
    }
    const entry = catalog.get(name);
    const check = entry?.validate(args);
    if (!check?.valid) return { isError: true, content: [{ type: 'text', text: check?.errorMessage ?? 'Unsupported A1 tool or arguments.' }] };
    const { confirm, ...input } = args;
    if (entry.model) input.bambu_model = 'a1';
    const progressToken = extra._meta?.progressToken;
    const result = await backend.callTool({ name, arguments: input }, undefined, {
      signal: extra.signal, timeout: 600_000,
      onprogress: progressToken === undefined ? undefined : update => extra.sendNotification({
        method: 'notifications/progress', params: { ...update, progressToken },
      }),
    });
    if (name === 'camera_snapshot' && !result.isError) {
      const { base64, format } = result.structuredContent;
      return { content: [{ type: 'image', data: base64, mimeType: format }] };
    }
    return result;
  });
}

async function serve() {
  const env = printerEnvironment();
  const backendPath = fileURLToPath(import.meta.resolve('bambu-printer-mcp'));
  const backend = new Client(identity, { capabilities: { elicitation: { form: {} } } });
  const server = new Server(identity, {
    capabilities: { tools: {} },
    instructions: 'Use absolute local paths. Ask before changing printer state. Never retry a timed-out print automatically. Layer counters alone do not confirm deposition; inspect saved camera evidence when a physical assessment is requested.',
  });
  // Hardware prompts must reach a person, never be accepted by the proxy.
  backend.setRequestHandler(ElicitRequestSchema, ({ params }, { signal }) => {
    if (!server.getClientCapabilities()?.elicitation) return { action: 'cancel' };
    return server.elicitInput(params, { signal, timeout: 300_000 });
  });
  try {
    await backend.connect(new StdioClientTransport({ command: process.execPath, args: [backendPath], cwd: dirname(backendPath), env }));
    const info = await configuration(backend, env.BAMBU_SERIAL);
    const { tools } = await backend.listTools();
    registerTools(server, backend, toolCatalog(tools), info);
    const done = new Promise(stop => {
      backend.onclose = stop;
      server.onclose = stop;
      process.stdin.once('end', stop);
      process.once('SIGTERM', stop);
      process.once('SIGINT', stop);
    });
    await server.connect(new StdioServerTransport());
    await done;
  } finally {
    await Promise.all([server.close(), backend.close()]);
  }
}

if (process.argv[2] === '--config') {
  const launch = { command: 'node', args: [`${manifest.name}/server.js`] };
  console.log(JSON.stringify({ mcpServers: { 'a1-lan': launch } }, null, 2));
} else {
  await serve();
}
