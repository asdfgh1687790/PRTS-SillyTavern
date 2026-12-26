/**
 * Returns the number of non-system messages after a chat message.
 * Reads live chat state on every call without allocating intermediate arrays.
 * @param {Array<object>} messages Chat messages
 * @param {number|string} messageId Message index
 * @returns {number|undefined} Message depth
 */
export function getMessageDepth(messages, messageId) {
    const index = Number(messageId);
    const length = messages.length;

    if (
        !Number.isInteger(index)
        || index < 0
        || index >= length
        || !(index in messages)
        || messages[index].is_system
    ) {
        return undefined;
    }

    let depth = 0;

    for (let i = index + 1; i < length; i++) {
        if (i in messages && !messages[i].is_system) {
            depth++;
        }
    }

    return depth;
}
