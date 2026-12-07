const userFields = ["ui", "general", "privacy", "stores", "helloCompleted", "mediaCostReminders"];
const hostFields = [...userFields, "agentSystemPrompt", "agentNodeTools"];

export function userSettings(settings: Record<string, unknown>, host = false, local = false) {
  return Object.fromEntries((host ? hostFields : local ? [...userFields, "personalization"] : userFields).filter(key => Object.hasOwn(settings, key)).map(key => [key, settings[key]]));
}
