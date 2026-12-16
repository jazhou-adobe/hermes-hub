/** Messages to Agents (agent-identity spec: Messages), shared by the Hub and the Command Center. */

/** The longest Message the Human can send an Agent, in characters. */
export const MAX_MESSAGE_CHARS = 16_000;
/** The line that opens every Message, so the Agent knows who is speaking. */
export const MESSAGE_PREFIX = "The Human, from the Hermes Hub Command Center:";
