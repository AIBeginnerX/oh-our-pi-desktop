import * as NodeCrypto from "node:crypto";
import { MessageId, ThreadId } from "@t3tools/contracts";

export const ASSISTANT_ROOM_MESSAGE_PREFIX = "room:";
export const ASSISTANT_ROOM_COMMAND_PREFIX = "server:assistant-room:";
export const roomMessagePrefix = (anchorThreadId: ThreadId) =>
  `${ASSISTANT_ROOM_MESSAGE_PREFIX}${anchorThreadId}:`;

export function roomMessageId(anchorThreadId: ThreadId, textLength: number) {
  const random = NodeCrypto.randomUUID();
  // The version 8 UUID carries the body length so a user can type the exact
  // quote delimiter without their text being mistaken for an attached quote.
  const uuid =
    textLength.toString(16).padStart(4, "0") + random.slice(4, 14) + "8" + random.slice(15);
  return MessageId.make(roomMessagePrefix(anchorThreadId) + uuid);
}

export const roomAnchorFromMessageId = (messageId: MessageId) =>
  ThreadId.make(messageId.slice(ASSISTANT_ROOM_MESSAGE_PREFIX.length, -37));

export const roomTextLength = (messageId: MessageId) =>
  Number.parseInt(messageId.slice(-36, -32), 16);
