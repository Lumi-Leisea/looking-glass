// @bun
// src/backend.ts
spindle.log.info("Looking Glass backend starting...");
async function getCharacterAssetMap(characterId, userId) {
  const assetMap = {};
  if (!characterId)
    return assetMap;
  try {
    const char = await spindle.characters.get(characterId, userId);
    const rawMap = char?.extensions?.risu_asset_map;
    if (rawMap && typeof rawMap === "object" && !Array.isArray(rawMap)) {
      for (const [key, val] of Object.entries(rawMap)) {
        if (typeof val === "string" && val.trim()) {
          assetMap[key] = val;
        }
      }
    }
  } catch (err) {
    spindle.log.warn(`[Looking Glass] Could not read character extensions for ${characterId}: ${err?.message || err}`);
  }
  try {
    const getGallery = spindle.characters.getGallery;
    if (typeof getGallery === "function") {
      const gallery = await getGallery.call(spindle.characters, characterId, userId);
      if (Array.isArray(gallery)) {
        for (const item of gallery) {
          if (item && typeof item.image_id === "string" && item.image_id) {
            if (typeof item.reference === "string" && item.reference) {
              assetMap[item.reference] = item.image_id;
            }
            if (typeof item.id === "string" && item.id) {
              const idRef = `gallery://${item.id}`;
              if (!assetMap[idRef])
                assetMap[idRef] = item.image_id;
            }
          }
        }
      }
    }
  } catch (err) {
    spindle.log.warn(`[Looking Glass] Could not read character gallery for ${characterId}: ${err?.message || err}`);
  }
  return assetMap;
}
spindle.onFrontendMessage(async (msg, userId) => {
  spindle.log.info(`Received message from frontend: ${msg.type} (user: ${userId})`);
  spindle.sendToFrontend({ type: "connection_test", status: "ok" }, userId);
  if (msg.type === "get_notes") {
    try {
      const activeChat = await spindle.chats.getActive(userId);
      if (!activeChat) {
        spindle.log.warn(`No active chat found for user ${userId} when requesting notes.`);
        spindle.sendToFrontend({ type: "notes_result", status: "no_chat", notes: "No active chat found. Please open a chat first." }, userId);
        return;
      }
      spindle.log.info(`Resolving notes for chat ${activeChat.id} (char: ${activeChat.character_id}) for user ${userId}`);
      const [{ text }, assetMap] = await Promise.all([
        spindle.macros.resolve("{{charCreatorNotes}}", {
          chatId: activeChat.id,
          characterId: activeChat.character_id,
          userId,
          commit: false
        }),
        getCharacterAssetMap(activeChat.character_id, userId)
      ]);
      spindle.log.info(`Successfully resolved notes (${text?.length || 0} chars, ${Object.keys(assetMap).length} assets)`);
      const hasNotes = !!text && text.trim().length > 0;
      spindle.sendToFrontend({
        type: "notes_result",
        status: hasNotes ? "ok" : "empty",
        notes: hasNotes ? text : "No creator notes found for this character.",
        characterId: activeChat.character_id,
        assetMap
      }, userId);
    } catch (err) {
      const errorMsg = err?.message || String(err);
      spindle.log.error(`Failed to resolve creator notes: ${errorMsg}`);
      spindle.sendToFrontend({ type: "notes_result", status: "error", notes: `Error: Failed to load notes. ${errorMsg}` }, userId);
    }
  }
});
spindle.on("CHAT_SWITCHED", (payload) => {
  spindle.log.info(`Chat switched to ${payload.chatId}, notifying frontend`);
  spindle.sendToFrontend({ type: "chat_switched", chatId: payload.chatId });
});
spindle.on("CHARACTER_EDITED", (payload) => {
  if (payload?.id) {
    spindle.sendToFrontend({ type: "character_edited", characterId: payload.id });
  }
});
