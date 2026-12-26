/**
 * A specialized Map class that provides consistent data storage by performing deep cloning of values.
 *
 * @template K, V
 * @extends Map<K, V>
 */
export class StructuredCloneMap extends Map {
    /**
     * Constructs a new StructuredCloneMap.
     * @param {object} options - Options for the map
     * @param {boolean} [options.cloneOnGet=true] - Whether to clone the value when getting it from the map
     * @param {boolean} [options.cloneOnSet=true] - Whether to clone the value when setting it in the map
     * @param {number} [options.maxSize=0] - Optional LRU capacity limit (0 = unbounded)
     */
    constructor({ cloneOnGet = true, cloneOnSet = true, maxSize = 0 } = {}) {
        super();
        this.cloneOnGet = cloneOnGet;
        this.cloneOnSet = cloneOnSet;
        this.maxSize = Number.isInteger(maxSize) && maxSize > 0 ? maxSize : 0;
    }

    /**
     * Adds a new element with a specified key and value to the Map. If an element with the same key already exists, the element will be updated.
     *
     * The set value will always be a deep clone of the provided value to provide consistent data storage.
     *
     * @param {K} key - The key to set
     * @param {V} value - The value to set
     * @returns {this} The updated map
     */
    set(key, value) {
        const stored = this.cloneOnSet ? structuredClone(value) : value;
        if (this.maxSize > 0) {
            if (super.has(key)) {
                super.delete(key);
            } else if (this.size >= this.maxSize) {
                const oldestKey = this.keys().next().value;
                if (oldestKey !== undefined) {
                    super.delete(oldestKey);
                }
            }
        }
        super.set(key, stored);
        return this;
    }

    /**
     * Returns a specified element from the Map object.
     * If the value that is associated to the provided key is an object, then you will get a reference to that object and any change made to that object will effectively modify it inside the Map.
     *
     * The returned value will always be a deep clone of the cached value.
     *
     * @param {K} key - The key to get the value for
     * @returns {V | undefined} Returns the element associated with the specified key. If no element is associated with the specified key, undefined is returned.
     */
    get(key) {
        if (!super.has(key)) {
            return undefined;
        }
        const value = super.get(key);
        if (this.maxSize > 0) {
            super.delete(key);
            super.set(key, value);
        }
        if (!this.cloneOnGet) {
            return value;
        }
        return structuredClone(value);
    }
}
