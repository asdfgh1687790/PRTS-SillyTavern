export function runSerialOperation(queues, key, operation) {
    const previous = queues.get(key) ?? Promise.resolve();
    const current = previous.catch(() => {}).then(operation);
    queues.set(key, current);
    return current.finally(() => {
        if (queues.get(key) === current) queues.delete(key);
    });
}
