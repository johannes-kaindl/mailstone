// vendored from obsidian-kit@0.161.1, src/apps/mailstone/core/commands/registry.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Die Registry ist code-kit `command-registry`; hier stehen nur der Probe-Typ und der eingebaute Satz. Kommandos registrieren sich
// als Arrays (keine Seiteneffekte beim Import); ohne `ensureDefaultCommands()` bleibt die Registry leer.
import { createCommandRegistry } from "../../../../code-kit/command-registry";
import { MAIL_COMMANDS } from "./mail-commands";
import type { CommandDescriptor, CommandProbe } from "./types";

const registry = createCommandRegistry<CommandProbe, CommandDescriptor>(() => MAIL_COMMANDS);

export const registerCommands = registry.register;
export const ensureDefaultCommands = registry.ensureDefaults;
export const resetCommands = registry.reset;
export const commandRegistry = registry.all;
export const findCommand = registry.find;
export const commandsFor = registry.for;
