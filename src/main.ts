// Verdrahtung: der gesamte Code der App lebt im Kit (obsidian-kit `src/apps/mailstone/`, vendort nach `src/vendor/kit-app/mailstone/`).
import { Plugin } from "obsidian";
import { mountMailstone } from "./vendor/kit-app/mailstone/index";

export default class MailstonePlugin extends Plugin {
  async onload(): Promise<void> {
    await mountMailstone(this);
  }
}
