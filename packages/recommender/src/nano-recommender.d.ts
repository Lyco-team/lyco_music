interface GenericInteraction<TUser extends string | number = string, TItem extends string | number = string> {
    /** The unique identifier of the user. */
    readonly userId: TUser;
    /** The unique identifier of the item. */
    readonly itemId: TItem;
    /** The interaction rating, score, weight or count value. */
    readonly rating: number;
    /** The type of interaction, e.g. 'view', 'purchase', 'rate'. */
    readonly type?: string;
    /** The timestamp when the interaction occurred (Date, string, or number in milliseconds). */
    readonly timestamp?: number | string | Date;
    /** The optional category classification of the item. */
    readonly itemCategory?: string;
    /** The optional descriptive tags/keywords of the item. */
    readonly itemTags?: string[];
}
interface Interaction extends GenericInteraction<string, string> {
}
interface GenericRecommendationReason<TUser extends string | number = string, TItem extends string | number = string> {
    /** The item ID that triggered this recommendation. */
    readonly triggerItemId?: TItem;
    /** The user ID that triggered this recommendation. */
    readonly triggerUserId?: TUser;
    /** The similarity score between the target and the trigger entity. */
    readonly similarity: number;
    /** The rating value given to/by the trigger entity. */
    readonly ratingGiven?: number;
    /** The explanation description in plain English text. */
    readonly explanation: string;
    /** The recommendation strategy or reason type. */
    readonly strategy?: string;
}
interface RecommendationReason extends GenericRecommendationReason<string, string> {
}
/**
 * Represents a recommendation result for an item.
 */
interface GenericRecommendation<TItem extends string | number = string, TUser extends string | number = string> {
    /** The unique identifier of the recommended item. */
    readonly itemId: TItem;
    /** The recommendation score calculated by the engine. */
    readonly score: number;
    /** Optional explanation details of why this recommendation was generated. */
    readonly reasons?: GenericRecommendationReason<TUser, TItem>[];
}
interface Recommendation extends GenericRecommendation<string, string> {
}
/**
 * A user's profile represented as a map of item IDs to rating values.
 */
type UserVector<TItem extends string | number = string> = Map<TItem, number>;
/**
 * The sparse matrix representation mapping user IDs to their respective user vectors.
 */
type SparseMatrixStorage<TUser extends string | number = string, TItem extends string | number = string> = Map<TUser, UserVector<TItem>>;
/**
 * Represents the serialized state of the sparse matrix storage.
 */
interface SerializedMatrixState {
    /** The nested matrix mapping user ID to items and ratings. */
    readonly storage: Record<string, Record<string, number>>;
    /** The item rating frequencies mapped by item ID. */
    readonly ratingsCount: Record<string, number>;
    /** The item view frequencies mapped by item ID. */
    readonly viewsCount: Record<string, number>;
    /** The item purchase frequencies mapped by item ID. */
    readonly purchasesCount: Record<string, number>;
    /** The item categories mapped by item ID. */
    readonly itemCategories?: Record<string, string>;
    /** The item tags mapped by item ID. */
    readonly itemTags?: Record<string, string[]>;
    /** Optional transition matrix and history state. */
    readonly transitionState?: SerializedTransitionState;
}
/**
 * Represents the serialized state of sequential transitions.
 */
interface SerializedTransitionState {
    readonly transitions: Record<string, Record<string, number>>;
    readonly userHistory?: Record<string, Array<{
        itemId: string;
        timestamp: number;
    }>>;
}
/**
 * Options for session-based recommendations.
 */
interface SessionRecommendationOptions {
    /** The session recommendation strategy: 'transition' or 'similarity'. Defaults to 'similarity'. */
    readonly sessionStrategy?: "transition" | "similarity";
    /** The decay factor for positional items in the active session. Defaults to 0.5. */
    readonly decayFactor?: number;
    /** The maximum number of recommendations to return. Optional. */
    readonly limit?: number;
    /** Whether to include explanation reasons for recommendations. Optional. */
    readonly explain?: boolean;
    /** Optional category filtering. */
    readonly filterCategory?: string;
    /** Optional tags filtering. */
    readonly filterTags?: string[];
    /** The similarity-based strategy to delegate to when using 'similarity' sessionStrategy. Defaults to 'item-based'. */
    readonly similarityStrategy?: "item-based" | "content-based";
    /** Optional minimum similarity threshold for recommendations. */
    readonly similarityThreshold?: number;
    /** Optional minimum intersection size for item-based similarity. */
    readonly minIntersectionSize?: number;
    /** Optional neighborhood limit (k) to use in similarity calculations. */
    readonly k?: number;
    /** Optional custom explanation formatter function. */
    readonly explanationFormatter?: ExplanationFormatter;
    /** Whether to use approximate nearest neighbor search via LSH. Optional. */
    readonly enableApproximateSearch?: boolean;
    /** Optional filter function to include/exclude item IDs. */
    readonly filter?: (itemId: string) => boolean;
    /** Optional array of item IDs to exclude from recommendations. */
    readonly excludeItemIds?: string[];
    /** Weight for the category similarity component in content-based similarity. Optional. */
    readonly categoryWeight?: number;
    /** Weight for the tags similarity component in content-based similarity. Optional. */
    readonly tagWeight?: number;
}
/**
 * Represents the full serialized state of the recommendation engine.
 */
interface RecommenderState {
    /** The version of the serialization format schema. */
    readonly version: string;
    /** The serialized state of the sparse matrix. */
    readonly matrix: SerializedMatrixState;
}
type ExplanationFormatter = (reason: RecommendationReason) => string;

/**
 * Base custom error class for the nano-recommender library.
 */
declare class RecommenderError extends Error {
    /**
     * Constructs a new RecommenderError.
     *
     * @param message The error message.
     */
    constructor(message: string);
}
/**
 * Error thrown when input validation fails.
 */
declare class ValidationError extends RecommenderError {
    /**
     * Constructs a new ValidationError.
     *
     * @param message The error message.
     */
    constructor(message: string);
}
/**
 * Error thrown when an interaction contains invalid or corrupt data.
 */
declare class InvalidInteractionError extends RecommenderError {
    /**
     * Constructs a new InvalidInteractionError.
     *
     * @param message The error message.
     */
    constructor(message: string);
}

/**
 * A performance-oriented, in-memory representation of a sparse interaction matrix.
 *
 * It uses nested maps (`Map<TUser, Map<TItem, number>>`) to efficiently store and query
 * user-item ratings/scores while minimizing memory overhead for sparse datasets.
 */
declare class SparseMatrix<TUser extends string | number = string, TItem extends string | number = string> {
    private readonly useIntegerMapping;
    private readonly maxUserProfileSize;
    private readonly userToIdx;
    private readonly idxToUser;
    private readonly itemToIdx;
    private readonly idxToItem;
    private userIdType;
    private itemIdType;
    private readonly storage;
    private readonly itemIndex;
    private readonly transpose;
    private interactionCount;
    private readonly ratingsCount;
    private readonly viewsCount;
    private readonly purchasesCount;
    private readonly itemCategories;
    private readonly itemTags;
    private readonly transitions;
    private readonly userHistory;
    private readonly userLsh;
    private readonly itemLsh;
    private isBatchLoading;
    constructor(options?: {
        useIntegerMapping?: boolean;
        maxUserProfileSize?: number | undefined;
        lshBands?: number;
        lshRows?: number;
    });
    getOriginalItemId(iIdx: any): string;
    getOriginalUserId(uIdx: any): string;
    toInternalUser(userId: any): any;
    toInternalItem(itemId: any): any;
    lookupInternalUser(userId: any): any;
    lookupInternalItem(itemId: any): any;
    /**
     * Adds a single user-item interaction to the sparse matrix.
     * Updates the rating if the interaction already exists.
     *
     * @param interaction The interaction payload to add.
     * @throws {InvalidInteractionError} If the interaction payload is invalid.
     */
    addInteraction(interaction: GenericInteraction<TUser, TItem>): void;
    private pruneUserProfile;
    private updateLshForInteraction;
    rebuildLshIndices(): void;
    getUserLshCandidates(userId: TUser, minMatches?: number): Set<TUser>;
    getUserLshCandidatesInternal(userId: any, minMatches?: number): Set<any>;
    getItemLshCandidates(itemId: TItem, minMatches?: number): Set<TItem>;
    getItemLshCandidatesInternal(itemId: any, minMatches?: number): Set<any>;
    /**
     * Validates the input interaction payload.
     *
     * @param interaction The interaction payload.
     * @throws {InvalidInteractionError} If the validation fails.
     */
    private validateInteraction;
    /**
     * Adds multiple user-item interactions to the sparse matrix.
     *
     * @param interactions Array of interaction payloads to add.
     * @throws {ValidationError} If the inputs argument is not an array.
     * @throws {InvalidInteractionError} If any of the interaction payloads are invalid.
     */
    addInteractions(interactions: GenericInteraction<TUser, TItem>[]): void;
    /**
     * Retrieves the interaction vector (profile) for a user.
     *
     * @param userId The unique identifier of the user.
     * @returns The user's interaction map, or undefined if the user has no interactions.
     */
    getUserVector(userId: TUser): ReadonlyMap<TItem, number> | undefined;
    /**
     * Retrieves the rating assigned by a user to a specific item.
     *
     * @param userId The unique identifier of the user.
     * @param itemId The unique identifier of the item.
     * @returns The rating/score if found, otherwise undefined.
     */
    getUserRating(userId: TUser, itemId: TItem): number | undefined;
    /**
     * Checks if a user has any interactions in the sparse matrix.
     *
     * @param userId The unique identifier of the user.
     * @returns True if the user exists, false otherwise.
     */
    hasUser(userId: TUser): boolean;
    /**
     * Checks if an item has any interactions in the sparse matrix.
     *
     * @param itemId The unique identifier of the item.
     * @returns True if the item exists, false otherwise.
     */
    hasItem(itemId: TItem): boolean;
    /**
     * Retrieves all unique user identifiers present in the matrix.
     *
     * @returns An array of unique user IDs.
     */
    getUserIds(): TUser[];
    /**
     * Retrieves all unique item identifiers present in the matrix.
     *
     * @returns An array of unique item IDs.
     */
    getItemIds(): TItem[];
    getInternalItemIds(): any[];
    /**
     * Returns the total number of unique users in the matrix.
     *
     * @returns The count of unique users.
     */
    getUserCount(): number;
    /**
     * Returns the total number of unique items in the matrix.
     *
     * @returns The count of unique items.
     */
    getItemCount(): number;
    /**
     * Returns the total number of interactions in the matrix.
     *
     * @returns The total interaction count.
     */
    getInteractionCount(): number;
    /**
     * Clears all interaction data from the matrix, releasing references.
     */
    clear(): void;
    /**
     * Retrieves the category classification for an item.
     *
     * @param itemId The unique identifier of the item.
     * @returns The item's category, or undefined if not set.
     */
    getItemCategory(itemId: TItem): string | undefined;
    /**
     * Retrieves the descriptive tags for an item.
     *
     * @param itemId The unique identifier of the item.
     * @returns The item's tags array, or undefined if not set.
     */
    getItemTags(itemId: TItem): string[] | undefined;
    /**
     * Checks whether the matrix is empty (contains no interactions).
     *
     * @returns True if the matrix contains no interactions, false otherwise.
     */
    isEmpty(): boolean;
    /**
     * Retrieves the ratings count map (item ID -> count of users who rated it).
     *
     * @returns The read-only ratings count map.
     */
    getRatingsCountMap(): ReadonlyMap<TItem, number>;
    /**
     * Retrieves the views count map (item ID -> count of users who viewed it).
     *
     * @returns The read-only views count map.
     */
    getViewsCountMap(): ReadonlyMap<TItem, number>;
    /**
     * Retrieves the purchases count map (item ID -> count of users who purchased it).
     *
     * @returns The read-only purchases count map.
     */
    getPurchasesCountMap(): ReadonlyMap<TItem, number>;
    /**
     * Retrieves the transpose matrix representation (item -> user -> rating).
     *
     * @returns The read-only transposed matrix.
     */
    getTransposeMatrix(): ReadonlyMap<TItem, ReadonlyMap<TUser, number>>;
    getTransposeMatrixRaw(): Map<any, Map<any, number>>;
    /**
     * Retrieves transitions from a given itemId.
     *
     * @param fromItemId The itemId representing the start of a transition.
     * @returns A map of target item IDs and their transition counts.
     */
    getTransitions(fromItemId: TItem): ReadonlyMap<TItem, number> | undefined;
    /**
     * Retrieves chronological history of item interactions for a user.
     *
     * @param userId The unique identifier of the user.
     * @returns An array of item ID and timestamp records.
     */
    getUserHistory(userId: TUser): ReadonlyArray<{
        itemId: TItem;
        timestamp: number;
    }> | undefined;
    private parseTimestamp;
    private recordTransition;
    private exportStateInternal;
    /**
     * Exports the internal sparse matrix representation to a JSON-compatible object.
     *
     * @returns The serialized state of the sparse matrix.
     */
    exportState(): SerializedMatrixState;
    private importStateInternal;
    /**
     * Clears the current matrix and restores it from a serialized state.
     *
     * @param state The serialized state of the sparse matrix to restore.
     * @throws {ValidationError} If the state payload is invalid or corrupt.
     */
    importState(state: SerializedMatrixState): void;
}

/**
 * Calculates the Euclidean norm (magnitude) of a sparse vector.
 *
 * @param vector The sparse vector representation.
 * @returns The Euclidean magnitude of the vector.
 */
declare function calculateMagnitude<T = string | number>(vector: ReadonlyMap<T, number>): number;
/**
 * Invalidates the cached magnitude for a modified vector.
 */
declare function invalidateMagnitudeCache(vector: ReadonlyMap<any, number>): void;
/**
 * Calculates the dot product between two sparse vectors.
 *
 * It optimizes the calculation by iterating over the smaller vector
 * and performing O(1) lookups in the larger vector.
 *
 * @param v1 The first sparse vector.
 * @param v2 The second sparse vector.
 * @returns The dot product value.
 */
declare function calculateDotProduct<T = string | number>(v1: ReadonlyMap<T, number>, v2: ReadonlyMap<T, number>): number;
/**
 * Normalizes a sparse vector to unit length (magnitude of 1).
 *
 * If the magnitude of the vector is 0, it returns a new empty map.
 *
 * @param vector The sparse vector to normalize.
 * @returns A new Map representing the normalized sparse vector.
 */
declare function normalizeVector<T = string | number>(vector: ReadonlyMap<T, number>): Map<T, number>;
/**
 * Calculates the number of shared items (keys) between two sparse vectors.
 *
 * It optimizes the calculation by iterating over the smaller vector.
 *
 * @param v1 The first sparse vector.
 * @param v2 The second sparse vector.
 * @returns The count of shared items.
 */
declare function intersectionSize<T = string | number>(v1: ReadonlyMap<T, number>, v2: ReadonlyMap<T, number>): number;
/**
 * Retrieves the set of item identifiers that are shared between two sparse vectors.
 *
 * It optimizes the intersection operation by iterating over the smaller vector.
 *
 * @param v1 The first sparse vector.
 * @param v2 The second sparse vector.
 * @returns A Set containing the shared item IDs.
 */
declare function sharedItems<T = string | number>(v1: ReadonlyMap<T, number>, v2: ReadonlyMap<T, number>): Set<T>;
/**
 * Caches and returns a sorted Int32Array of internal IDs (which are numbers) for a sparse vector.
 */
declare function getSortedKeys(v: ReadonlyMap<any, number>): Int32Array;
/**
 * Invalidates the cached sorted keys for a modified vector.
 */
declare function invalidateSortedKeysCache(v: ReadonlyMap<any, number>): void;
/**
 * Checks if two sorted Int32Arrays share at least one element using a two-pointer approach.
 */
declare function hasOverlapSorted(arrA: Int32Array, arrB: Int32Array): boolean;

/**
 * Contract representing a similarity computation algorithm between two sparse vectors.
 */
interface SimilarityFunction {
    /**
     * Calculates the similarity score between two sparse vectors.
     *
     * @param vectorA The first sparse vector.
     * @param vectorB The second sparse vector.
     * @param minIntersectionSize The minimum number of shared items required to compute similarity.
     * @returns A similarity score (higher values represent higher similarity).
     */
    (vectorA: ReadonlyMap<number | string, number>, vectorB: ReadonlyMap<number | string, number>, minIntersectionSize?: number): number;
}

/**
 * Calculates the Cosine Similarity between two sparse vectors.
 *
 * Score ranges from -1.0 to 1.0 (or 0.0 to 1.0 if rating values are strictly positive).
 * Returns 0.0 if either vector has a magnitude of 0.0 or if the intersection size is below threshold.
 *
 * @param vectorA The first sparse vector.
 * @param vectorB The second sparse vector.
 * @param minIntersectionSize The minimum number of shared items required to compute similarity.
 * @returns The cosine similarity score.
 */
declare const cosineSimilarity: SimilarityFunction;

/**
 * Calculates the Jaccard Similarity coefficient between the key sets of two sparse vectors.
 *
 * Jaccard similarity treats elements as binary attributes (present or absent).
 * Score ranges from 0.0 to 1.0. Returns 0.0 if both vectors are empty.
 *
 * @param vectorA The first sparse vector.
 * @param vectorB The second sparse vector.
 * @returns The Jaccard similarity coefficient score.
 */
declare const jaccardSimilarity: SimilarityFunction;

/**
 * Calculates the Pearson Correlation Coefficient between two sparse vectors.
 *
 * It subtracts the mean rating of each vector from its components (mean-centering)
 * before calculating the cosine similarity.
 *
 * Returns 0.0 if either vector has a magnitude of 0.0 (e.g. all ratings are the same)
 * or if there are no items in common or if either vector is empty or if the intersection size is below threshold.
 *
 * @param vectorA The first sparse vector.
 * @param vectorB The second sparse vector.
 * @param minIntersectionSize The minimum number of shared items required to compute similarity.
 * @returns The Pearson Correlation coefficient.
 */
declare const pearsonCorrelation: SimilarityFunction;

/**
 * A simple, in-memory cache for storing similarity scores between entities.
 *
 * It provides O(1) retrieval and handles symmetric keys.
 */
declare class SimilarityCache {
    private readonly maxEntries?;
    private readonly cache;
    private readonly index;
    private readonly idMap;
    private readonly idToMap;
    private head;
    private tail;
    private hits;
    private misses;
    toInternal?: (id: string | number) => string | number;
    /**
     * Constructs a new SimilarityCache.
     *
     * @param maxEntries Optional capacity limit. If exceeded, oldest entries are evicted (LRU).
     */
    constructor(maxEntries?: number | undefined);
    private removeNode;
    private addToTail;
    private moveToTail;
    private getId;
    /**
     * Generates a symmetric cache key for a pair of identifiers as a 53-bit safe integer.
     *
     * @param id1 The first identifier.
     * @param id2 The second identifier.
     * @returns The symmetric numeric cache key.
     */
    private getCacheKey;
    /**
     * Retrieves a similarity score from the cache.
     * Updates access order for LRU if cached and capacity is limited.
     *
     * @param id1 The first identifier.
     * @param id2 The second identifier.
     * @returns The cached score, or undefined if not cached.
     */
    get(id1: string | number, id2: string | number): number | undefined;
    /**
     * Stores a similarity score in the cache.
     * Performs LRU eviction if capacity limit is exceeded.
     *
     * @param id1 The first identifier.
     * @param id2 The second identifier.
     * @param score The similarity score value.
     */
    set(id1: string | number, id2: string | number, score: number): void;
    /**
     * Invalidates all cached similarities involving a specific identifier.
     *
     * @param id The identifier to invalidate.
     */
    invalidate(id: string | number): void;
    /**
     * Clears all cached similarities and tracking metadata.
     */
    clear(): void;
    /**
     * Retrieves the current size of the cache.
     *
     * @returns The number of entries in the cache.
     */
    size(): number;
    /**
     * Retrieves hit and miss stats for the cache.
     */
    getStats(): {
        hits: number;
        misses: number;
        size: number;
        hitRate: number;
    };
    /**
     * Resets hit and miss stats counters.
     */
    resetStats(): void;
}

/**
 * Configuration options for the item-based collaborative filtering recommender.
 */
interface ItemBasedRecommendationOptions<TItem extends string | number = string> {
    /** Maximum number of recommendations to return. Defaults to 10. */
    readonly limit?: number;
    /** Minimum similarity score between items to be considered. Defaults to 0.0. */
    readonly similarityThreshold?: number;
    /** Whether to exclude items the user has already interacted with. Defaults to true. */
    readonly excludeInteracted?: boolean;
    /** The similarity function to use. Defaults to cosineSimilarity. */
    readonly similarityFunction?: SimilarityFunction;
    /** Minimum number of shared items required to compute similarity. Defaults to 1. */
    readonly minIntersectionSize?: number;
    /** Optional filter function to include/exclude item IDs. */
    readonly filter?: (itemId: TItem) => boolean;
    /** Optional array of item IDs to exclude from recommendations. */
    readonly excludeItemIds?: TItem[];
    /** Limit the similarity calculation to the top k nearest neighbors. Optional. */
    readonly k?: number | undefined;
    /** Whether to include explanation reasons for the recommendations. Optional. */
    readonly explain?: boolean;
    /** Optional category to filter item recommendations by. */
    readonly filterCategory?: string;
    /** Optional tags to filter item recommendations by (matches items having at least one of these tags). */
    readonly filterTags?: string[];
    /** Whether to use approximate nearest neighbor search via LSH. */
    readonly enableApproximateSearch?: boolean;
    /** Minimum number of LSH band matches required for a candidate. Optional. */
    readonly lshMinBandMatches?: number;
}
/**
 * Recommends items for a user vector (pseudo-user profile) using Item-Based Collaborative Filtering.
 */
declare function recommendForUserVector<TUser extends string | number = string, TItem extends string | number = string>(matrix: SparseMatrix<TUser, TItem>, userVector: ReadonlyMap<TItem, number>, options?: ItemBasedRecommendationOptions<TItem>, cache?: SimilarityCache): GenericRecommendation<TItem, TUser>[];
/**
 * Recommends items for a target user using Item-Based Collaborative Filtering.
 */
declare function recommendForUser<TUser extends string | number = string, TItem extends string | number = string>(matrix: SparseMatrix<TUser, TItem>, userId: TUser, options?: ItemBasedRecommendationOptions<TItem>, cache?: SimilarityCache): GenericRecommendation<TItem, TUser>[];

/**
 * Configuration options for the user-based collaborative filtering recommender.
 */
interface UserBasedRecommendationOptions<TItem extends string | number = string> {
    /** Maximum number of recommendations to return. Defaults to 10. */
    readonly limit?: number;
    /** Minimum similarity score between users to be considered. Defaults to 0.0. */
    readonly similarityThreshold?: number;
    /** Whether to exclude items the target user has already rated. Defaults to true. */
    readonly excludeInteracted?: boolean;
    /** The similarity function to use. Defaults to cosineSimilarity. */
    readonly similarityFunction?: SimilarityFunction;
    /** Minimum number of shared items required to compute similarity. Defaults to 1. */
    readonly minIntersectionSize?: number;
    /** Optional filter function to include/exclude item IDs. */
    readonly filter?: (itemId: TItem) => boolean;
    /** Optional array of item IDs to exclude from recommendations. */
    readonly excludeItemIds?: TItem[];
    /** Limit the similarity calculation to the top k nearest neighbors. Optional. */
    readonly k?: number | undefined;
    /** Whether to include explanation reasons for the recommendations. Optional. */
    readonly explain?: boolean;
    /** Optional category to filter item recommendations by. */
    readonly filterCategory?: string;
    /** Optional tags to filter item recommendations by (matches items having at least one of these tags). */
    readonly filterTags?: string[];
    /** Whether to use approximate nearest neighbor search via LSH. */
    readonly enableApproximateSearch?: boolean;
}
/**
 * Recommends items for a target user using User-Based Collaborative Filtering.
 */
declare function recommendFromSimilarUsers<TUser extends string | number = string, TItem extends string | number = string>(matrix: SparseMatrix<TUser, TItem>, userId: TUser, options?: UserBasedRecommendationOptions<TItem>, cache?: SimilarityCache): GenericRecommendation<TItem, TUser>[];

/**
 * Configuration options for the content-based recommendation strategy.
 */
interface ContentBasedRecommendationOptions<TItem extends string | number = string> {
    /** Maximum number of recommendations to return. Defaults to 10. */
    readonly limit?: number;
    /** Minimum similarity score between items to be considered. Defaults to 0.0. */
    readonly similarityThreshold?: number;
    /** Whether to exclude items the user has already interacted with. Defaults to true. */
    readonly excludeInteracted?: boolean;
    /** Weight for the category similarity component. Defaults to 0.5. */
    readonly categoryWeight?: number;
    /** Weight for the tags similarity component. Defaults to 0.5. */
    readonly tagWeight?: number;
    /** Optional filter function to include/exclude item IDs. */
    readonly filter?: (itemId: TItem) => boolean;
    /** Optional array of item IDs to exclude from recommendations. */
    readonly excludeItemIds?: TItem[];
    /** Limit the similarity calculation to the top k nearest neighbors. Optional. */
    readonly k?: number | undefined;
    /** Whether to include explanation reasons for the recommendations. Optional. */
    readonly explain?: boolean;
    /** Optional category to filter item recommendations by. */
    readonly filterCategory?: string;
    /** Optional tags to filter item recommendations by (matches items having at least one of these tags). */
    readonly filterTags?: string[];
}
/**
 * Computes the content-based similarity between two items based on their category and tags.
 */
declare function computeContentSimilarity<TUser extends string | number = string, TItem extends string | number = string>(matrix: SparseMatrix<TUser, TItem>, itemId1: TItem, itemId2: TItem, categoryWeight?: number, tagWeight?: number): number;
/**
 * Recommends items for a target user vector using Content-Based Filtering.
 */
declare function recommendContentBasedForVector<TUser extends string | number = string, TItem extends string | number = string>(matrix: SparseMatrix<TUser, TItem>, userVector: ReadonlyMap<TItem, number>, options?: ContentBasedRecommendationOptions<TItem>, cache?: SimilarityCache): GenericRecommendation<TItem, TUser>[];
/**
 * Recommends items for a target user using Content-Based Filtering.
 */
declare function recommendContentBased<TUser extends string | number = string, TItem extends string | number = string>(matrix: SparseMatrix<TUser, TItem>, userId: TUser, options?: ContentBasedRecommendationOptions<TItem>, cache?: SimilarityCache): GenericRecommendation<TItem, TUser>[];

/**
 * Recommends items based on sequential transition probabilities using a simple Markov Chain model.
 *
 * @param matrix The sparse interaction matrix.
 * @param sessionItemIds The array of item IDs in the current session (chronological order).
 * @param options Configurable options for session recommendation.
 * @returns An array of ranked recommendation objects.
 */
declare function recommendSessionTransition<TUser extends string | number = string, TItem extends string | number = string>(matrix: SparseMatrix<TUser, TItem>, sessionItemIds: TItem[], options?: SessionRecommendationOptions): GenericRecommendation<TItem, TUser>[];
/**
 * Recommends items based on similarity to items in the active session.
 *
 * @param matrix The sparse interaction matrix.
 * @param sessionItemIds The array of item IDs in the current session (chronological order).
 * @param options Configurable options for session recommendation.
 * @param itemCache Optional cache for item-based similarity.
 * @param contentCache Optional cache for content-based similarity.
 * @returns An array of ranked recommendation objects.
 */
declare function recommendSessionSimilarity<TUser extends string | number = string, TItem extends string | number = string>(matrix: SparseMatrix<TUser, TItem>, sessionItemIds: TItem[], options?: SessionRecommendationOptions, itemCache?: SimilarityCache, contentCache?: SimilarityCache): GenericRecommendation<TItem, TUser>[];

/**
 * Configuration options for the NanoRecommender engine.
 */
interface NanoRecommenderConfig {
    /** The default strategy to use in the recommend method. Defaults to 'item-based'. */
    readonly defaultStrategy?: "item-based" | "user-based" | "hybrid" | "content-based" | "auto";
    /** The default similarity threshold. Defaults to 0.0. */
    readonly defaultSimilarityThreshold?: number;
    /** The default fallback strategy for cold start users. Defaults to 'most-rated'. */
    readonly defaultFallbackStrategy?: "most-rated" | "most-viewed" | "most-purchased" | "none";
    /** Optional weights mapping interaction types to rating multipliers. */
    readonly interactionWeights?: Record<string, number>;
    /** Optional half-life in days for time-decay weighting. Must be a positive number. */
    readonly decayHalfLifeDays?: number;
    /** Optional capacity limit for similarity caches. Must be a positive integer. */
    readonly maxSimilarityCacheSize?: number;
    /** The default minimum intersection size required to compute similarity. Defaults to 1. */
    readonly defaultMinIntersectionSize?: number;
    /** The default neighborhood limit (k) to use in recommendation calculations. Optional. */
    readonly defaultK?: number;
    /** The default weighting parameter alpha for hybrid strategy. Must be between 0.0 and 1.0. Defaults to 0.5. */
    readonly defaultHybridAlpha?: number;
    /** The default explain option to include reasons in recommendation results. Optional. */
    readonly defaultExplain?: boolean;
    /** The default category weight for content-based similarity. Optional. Defaults to 0.5. */
    readonly defaultContentCategoryWeight?: number;
    /** The default tag weight for content-based similarity. Optional. Defaults to 0.5. */
    readonly defaultContentTagWeight?: number;
    /** Optional maximum user profile size for capping. Must be a positive integer. */
    readonly maxUserProfileSize?: number;
    /** Strategy for WebAssembly usage: 'auto', 'always', or 'never'. Defaults to 'auto'. */
    readonly wasmStrategy?: "auto" | "always" | "never";
    /** Crossover minimum vector size for WASM auto strategy. Defaults to 20. */
    readonly wasmMinVectorSize?: number;
    /** Optional custom explanation formatter function. */
    readonly explanationFormatter?: ExplanationFormatter;
    /** Whether to use approximate nearest neighbor search via LSH by default. Optional. */
    readonly enableApproximateSearch?: boolean;
    /** Number of bands for LSH index. Optional. */
    readonly lshBands?: number;
    /** Number of rows per band for LSH index. Optional. */
    readonly lshRows?: number;
    /** Minimum number of LSH band matches required for a candidate. Optional. */
    readonly lshMinBandMatches?: number;
}
/**
 * Statistics representing the current state of the recommendation engine dataset.
 */
interface RecommenderStats {
    /** Number of unique users in the engine database. */
    readonly userCount: number;
    /** Number of unique items in the engine database. */
    readonly itemCount: number;
    /** Total number of interactions recorded in the engine database. */
    readonly interactionCount: number;
}
/**
 * Options for the recommendation method.
 */
interface RecommendationOptions extends ItemBasedRecommendationOptions, UserBasedRecommendationOptions, ContentBasedRecommendationOptions {
    /** The recommendation strategy to use: 'item-based' | 'user-based' | 'hybrid' | 'content-based' | 'auto'. */
    readonly strategy?: "item-based" | "user-based" | "hybrid" | "content-based" | "auto";
    /** Fallback strategy for cold start users. Defaults to constructor default fallback strategy. */
    readonly fallbackStrategy?: "most-rated" | "most-viewed" | "most-purchased" | "none";
    /** The weighting parameter alpha for hybrid strategy on this query. Optional. */
    readonly hybridAlpha?: number | undefined;
    /** The collaborative filtering base strategy to use for hybrid recommendation. Optional. */
    readonly hybridBaseStrategy?: "item-based" | "user-based" | "content-based" | undefined;
    /** The popularity strategy to use for hybrid recommendation. Optional. */
    readonly hybridPopularityStrategy?: "most-rated" | "most-viewed" | "most-purchased" | "content-based" | undefined;
    /** Whether to include explanation reasons for the recommendations. Optional. */
    readonly explain?: boolean;
    /** Whether to automatically detect and use the user's chronological interaction session. Optional. */
    readonly useSession?: boolean;
    /** The session strategy to use: 'transition' | 'similarity'. Optional. */
    readonly sessionStrategy?: "transition" | "similarity";
    /** The exponential decay factor for sequential weights. Optional. */
    readonly decayFactor?: number;
    /** The similarity strategy to delegate to if using 'similarity' session strategy. Optional. */
    readonly similarityStrategy?: "item-based" | "content-based";
    /** Optional custom explanation formatter function. */
    readonly explanationFormatter?: ExplanationFormatter;
    /** Whether to use approximate nearest neighbor search via LSH for this query. Optional. */
    readonly enableApproximateSearch?: boolean;
    /** Minimum number of LSH band matches required for a candidate. Optional. */
    readonly lshMinBandMatches?: number;
}
/**
 * The unified public entrypoint facade for the nano-recommender library.
/**
 * Standard configurations presets for specific business domains.
 */
declare const PRESETS: {
    ecommerce: {
        defaultStrategy: "hybrid";
        defaultFallbackStrategy: "most-purchased";
        defaultSimilarityThreshold: number;
        defaultMinIntersectionSize: number;
        defaultK: number;
        defaultHybridAlpha: number;
        interactionWeights: {
            purchase: number;
            cart: number;
            view: number;
        };
    };
    media: {
        defaultStrategy: "item-based";
        defaultFallbackStrategy: "most-viewed";
        defaultSimilarityThreshold: number;
        defaultMinIntersectionSize: number;
        defaultK: number;
        decayHalfLifeDays: number;
        interactionWeights: {
            watch: number;
            click: number;
        };
    };
};
/**
 * The unified public entrypoint facade for the nano-recommender library.
 *
 * It manages an internal sparse interaction matrix and exposes simple APIs
 * for loading datasets and running recommendation queries without exposing internals.
 */
declare class NanoRecommender {
    private readonly matrix;
    private readonly itemCache;
    private readonly userCache;
    private readonly contentCache;
    private readonly defaultStrategy;
    private readonly defaultThreshold;
    private readonly defaultMinIntersectionSize;
    private readonly defaultK;
    private readonly defaultHybridAlpha;
    private readonly defaultExplain;
    private readonly defaultContentCategoryWeight;
    private readonly defaultContentTagWeight;
    private readonly defaultFallback;
    private readonly interactionWeights?;
    private readonly decayHalfLifeDays?;
    private lastReferenceTimeMs;
    private lastItemMinIntersectionSize;
    private lastUserMinIntersectionSize;
    private readonly maxUserProfileSize;
    private readonly wasmStrategy;
    private readonly wasmMinVectorSize;
    private readonly explanationFormatter;
    private readonly defaultEnableApproximateSearch;
    private readonly lshBands?;
    private readonly lshRows?;
    private readonly lshMinBandMatches?;
    /**
     * Constructs a new NanoRecommender instance.
     *
     * @param config Optional engine configurations or preset name.
     */
    constructor(config?: NanoRecommenderConfig | "ecommerce" | "media");
    /**
     * Creates a NanoRecommender instance pre-configured for a specific domain preset.
     *
     * @param preset The name of the preset ("ecommerce" | "media").
     * @param configOverrides Optional configurations to override preset defaults.
     * @returns A pre-configured NanoRecommender instance.
     */
    static fromPreset(preset: "ecommerce" | "media", configOverrides?: NanoRecommenderConfig): NanoRecommender;
    private mapOptionsFilters;
    private extractItemBasedOptions;
    private extractUserBasedOptions;
    private extractContentBasedOptions;
    private mapRecommendationsToOriginal;
    /**
     * Clears the current interactions and loads a new batch bulk dataset.
     *
     * @param interactions The array of interactions to load.
     * @param options Optional load configurations (e.g., custom referenceTime).
     */
    load(interactions: Interaction[], options?: {
        readonly referenceTime?: number | string | Date;
    }): void;
    /**
     * Adds a single user-item interaction in real-time.
     * Automatically processes the interaction's weight, applies time-decay relative
     * to the last reference time, updates the sparse matrix, and invalidates the
     * similarity cache for the affected user and item.
     *
     * @param interaction The interaction object to add or update.
     */
    addInteraction(interaction: Interaction): void;
    /**
     * Generates item recommendations for a user based on the selected strategy.
     *
     * @param userId The unique identifier of the target user.
     * @param options Configurable options for the recommendation process.
     * @returns An array of ranked recommendation objects.
     */
    recommend(userId: string, options?: RecommendationOptions): Recommendation[];
    /**
     * Generates recommendations using a Hybrid Strategy combining CF and Popularity scores (internal).
     */
    private recommendHybridInternal;
    /**
     * Generates recommendations using a Hybrid Strategy combining CF and Popularity scores.
     *
     * @param userId The unique identifier of the target user.
     * @param options Recommendation options containing hybrid strategy configs.
     * @returns An array of ranked recommendation objects.
     */
    recommendHybrid(userId: string, options?: RecommendationOptions): Recommendation[];
    /**
     * Handles recommendation for cold-start users.
     */
    private handleColdStart;
    private recommendItemBasedInternal;
    /**
     * Generates recommendations using Item-Based Collaborative Filtering.
     *
     * @param userId The unique identifier of the target user.
     * @param options Item-based recommendation options.
     * @returns An array of ranked recommendation objects.
     */
    recommendItemBased(userId: string, options?: RecommendationOptions): Recommendation[];
    private recommendUserBasedInternal;
    /**
     * Generates recommendations using User-Based Collaborative Filtering.
     *
     * @param userId The unique identifier of the target user.
     * @param options User-based recommendation options.
     * @returns An array of ranked recommendation objects.
     */
    recommendUserBased(userId: string, options?: RecommendationOptions): Recommendation[];
    private recommendContentBasedInternal;
    /**
     * Generates recommendations using Content-Based Filtering.
     *
     * @param userId The unique identifier of the target user.
     * @param options Content-based recommendation options.
     * @returns An array of ranked recommendation objects.
     */
    recommendContentBased(userId: string, options?: RecommendationOptions): Recommendation[];
    private recommendSessionInternal;
    /**
     * Recommends items based on an active session of item interactions.
     *
     * @param sessionItemIds Array of item IDs in the current session (chronological order).
     * @param options Configurable options for the session recommendation.
     * @returns An array of ranked recommendation objects.
     */
    recommendSession(sessionItemIds: string[], options?: SessionRecommendationOptions): Recommendation[];
    /**
     * Clears all interactions and internal datasets from the engine.
     */
    clear(): void;
    /**
     * Retrieves summary statistics of the loaded dataset.
     *
     * @returns An object containing user, item, and interaction counts.
     */
    stats(): RecommenderStats;
    /**
     * Tracks and retrieves operational internal metrics (hit rates, memory usage, etc.).
     */
    metrics(): RecommenderMetrics;
    /**
     * Returns a builder instance for querying user recommendations using method chaining.
     *
     * @param userId The unique identifier of the target user.
     * @returns A query builder instance.
     */
    query(userId: string): RecommendationQueryBuilder;
    /**
     * Returns a builder instance for querying session recommendations using method chaining.
     *
     * @param sessionItemIds List of unique item IDs in the active session.
     * @returns A session query builder instance.
     */
    querySession(sessionItemIds: string[]): SessionRecommendationQueryBuilder;
    /**
     * Exports the entire internal state of the recommender engine.
     *
     * @returns The serialized RecommenderState object.
     */
    export(): RecommenderState;
    /**
     * Restores the recommender engine state from a serialized state.
     * Invalidates internal similarity caches.
     *
     * @param state The serialized RecommenderState to import.
     * @throws {ValidationError} If the state version is unsupported or payload is invalid.
     */
    import(state: RecommenderState): void;
    private validateFilteringOptions;
}
/**
 * Builder class for constructing and executing recommendation queries.
 */
declare class RecommendationQueryBuilder {
    private readonly recommender;
    private readonly userId;
    private readonly options;
    constructor(recommender: NanoRecommender, userId: string);
    withStrategy(strategy: "item-based" | "user-based" | "hybrid" | "content-based" | "auto"): this;
    withLimit(limit: number): this;
    withSimilarityThreshold(threshold: number): this;
    withMinIntersectionSize(size: number): this;
    withK(k: number): this;
    explain(explain?: boolean): this;
    withApproximateSearch(enable?: boolean): this;
    excludeItemIds(itemIds: string[]): this;
    withFilter(filter: (itemId: string) => boolean): this;
    withCategory(category: string): this;
    withTags(tags: string[]): this;
    withHybridAlpha(alpha: number): this;
    withHybridBaseStrategy(baseStrategy: "item-based" | "user-based" | "content-based"): this;
    withHybridPopularityStrategy(popularityStrategy: "most-rated" | "most-viewed" | "most-purchased" | "content-based"): this;
    withSession(useSession?: boolean): this;
    withSessionStrategy(strategy: "transition" | "similarity"): this;
    withSessionDecayFactor(decayFactor: number): this;
    withSessionSimilarityStrategy(strategy: "item-based" | "content-based"): this;
    execute(): Recommendation[];
}
/**
 * Builder class for constructing and executing session recommendation queries.
 */
declare class SessionRecommendationQueryBuilder {
    private readonly recommender;
    private readonly sessionItemIds;
    private readonly options;
    constructor(recommender: NanoRecommender, sessionItemIds: string[]);
    withLimit(limit: number): this;
    withSessionStrategy(strategy: "transition" | "similarity"): this;
    withSessionDecayFactor(decayFactor: number): this;
    withSessionSimilarityStrategy(strategy: "item-based" | "content-based"): this;
    withSimilarityThreshold(threshold: number): this;
    withMinIntersectionSize(size: number): this;
    withK(k: number): this;
    explain(explain?: boolean): this;
    excludeItemIds(itemIds: string[]): this;
    withFilter(filter: (itemId: string) => boolean): this;
    withCategory(category: string): this;
    withTags(tags: string[]): this;
    execute(): Recommendation[];
}
interface CacheStats {
    readonly hits: number;
    readonly misses: number;
    readonly size: number;
    readonly hitRate: number;
}
interface RecommenderMetrics {
    readonly cacheHitRate: number;
    readonly memoryUsage?: {
        readonly rss: number;
        readonly heapTotal: number;
        readonly heapUsed: number;
        readonly external: number;
        readonly arrayBuffers?: number;
    };
    readonly cacheDetails: {
        readonly itemCache: CacheStats;
        readonly userCache: CacheStats;
        readonly contentCache: CacheStats;
    };
    readonly stats: RecommenderStats;
}

/**
 * An asynchronous client wrapper for NanoRecommender that runs all computations
 * inside a Web Worker to prevent blocking the main UI thread.
 */
declare class NanoRecommenderWorker {
    private readonly worker;
    private readonly pendingRequests;
    private nextRequestId;
    /**
     * Constructs a new NanoRecommenderWorker instance.
     *
     * @param workerOrUrl Optional pre-instantiated Worker or worker script URL/path.
     * @param options Optional configuration for the new Worker (e.g. { type: 'module' }).
     */
    constructor(workerOrUrl?: any, options?: {
        type?: "module" | "classic";
    });
    private handleMessage;
    private sendRequest;
    /**
     * Initializes the recommender instance inside the worker.
     */
    init(config?: NanoRecommenderConfig): Promise<void>;
    /**
     * Loads a dataset of user-item interactions inside the worker.
     */
    load(interactions: Interaction[], options?: {
        readonly referenceTime?: number | string | Date;
    }): Promise<void>;
    /**
     * Adds or updates a single user-item interaction in real-time inside the worker.
     */
    addInteraction(interaction: Interaction): Promise<void>;
    /**
     * Generates recommendation array for a user asynchronously.
     */
    recommend(userId: string, options?: RecommendationOptions): Promise<Recommendation[]>;
    /**
     * Recommends items based on an active session of item interactions asynchronously.
     */
    recommendSession(sessionItemIds: string[], options?: SessionRecommendationOptions): Promise<Recommendation[]>;
    /**
     * Directly triggers Item-Based Collaborative Filtering asynchronously.
     */
    recommendItemBased(userId: string, options?: ItemBasedRecommendationOptions): Promise<Recommendation[]>;
    /**
     * Directly triggers User-Based Collaborative Filtering asynchronously.
     */
    recommendUserBased(userId: string, options?: UserBasedRecommendationOptions): Promise<Recommendation[]>;
    /**
     * Directly triggers Content-Based Filtering asynchronously.
     */
    recommendContentBased(userId: string, options?: ContentBasedRecommendationOptions): Promise<Recommendation[]>;
    /**
     * Directly triggers Hybrid Recommendation Strategy asynchronously.
     */
    recommendHybrid(userId: string, options?: RecommendationOptions): Promise<Recommendation[]>;
    /**
     * Clears all interaction matrices and cache data inside the worker.
     */
    clear(): Promise<void>;
    /**
     * Retrieves summary statistics of the loaded dataset inside the worker.
     */
    stats(): Promise<RecommenderStats>;
    /**
     * Exports the internal state of the recommender engine inside the worker.
     */
    export(): Promise<RecommenderState>;
    /**
     * Restores the recommender engine state from a serialized state object inside the worker.
     */
    import(state: RecommenderState): Promise<void>;
    /**
     * Resets the recommender instance inside the worker.
     */
    reset(): Promise<void>;
    /**
     * Terminates the underlying worker thread and rejects all pending requests.
     */
    terminate(): void;
}

/**
 * Dynamically loads and initializes the compiled Rust WebAssembly module.
 * Returns true if successful, false otherwise.
 */
declare function loadWasm(): Promise<boolean>;
/**
 * Returns true if the WebAssembly module has been successfully loaded.
 */
declare function isWasmLoaded(): boolean;
/**
 * Dynamically enables or disables WebAssembly acceleration.
 */
declare function setWasmEnabled(enabled: boolean): void;
declare function setWasmStrategy(strategy: "auto" | "always" | "never"): void;
declare function getWasmStrategy(): "auto" | "always" | "never";
declare function setWasmMinVectorSize(size: number): void;
declare function getWasmMinVectorSize(): number;
/**
 * Determines whether WebAssembly should be used to accelerate vector similarity calculations.
 */
declare function shouldWasmAccelerate(vectorA: ReadonlyMap<any, number>, vectorB: ReadonlyMap<any, number>): boolean;

/**
 * Retrieves the most rated items ranked by the count of users who rated them.
 *
 * @param matrix The sparse interaction matrix.
 * @param limit The maximum number of recommendations to return.
 * @param options Optional filters for item IDs.
 * @returns An array of ranked recommendation objects.
 */
declare function getMostRated<TUser extends string | number = string, TItem extends string | number = string>(matrix: SparseMatrix<TUser, TItem>, limit: number, options?: {
    readonly filter?: (itemId: TItem) => boolean;
    readonly excludeItemIds?: TItem[];
    readonly explain?: boolean;
    readonly filterCategory?: string;
    readonly filterTags?: string[];
}): GenericRecommendation<TItem, TUser>[];
/**
 * Retrieves the most viewed items ranked by the count of user views.
 *
 * @param matrix The sparse interaction matrix.
 * @param limit The maximum number of recommendations to return.
 * @param options Optional filters for item IDs.
 * @returns An array of ranked recommendation objects.
 */
declare function getMostViewed<TUser extends string | number = string, TItem extends string | number = string>(matrix: SparseMatrix<TUser, TItem>, limit: number, options?: {
    readonly filter?: (itemId: TItem) => boolean;
    readonly excludeItemIds?: TItem[];
    readonly explain?: boolean;
    readonly filterCategory?: string;
    readonly filterTags?: string[];
}): GenericRecommendation<TItem, TUser>[];
/**
 * Retrieves the most purchased items ranked by the count of user purchases.
 *
 * @param matrix The sparse interaction matrix.
 * @param limit The maximum number of recommendations to return.
 * @param options Optional filters for item IDs.
 * @returns An array of ranked recommendation objects.
 */
declare function getMostPurchased<TUser extends string | number = string, TItem extends string | number = string>(matrix: SparseMatrix<TUser, TItem>, limit: number, options?: {
    readonly filter?: (itemId: TItem) => boolean;
    readonly excludeItemIds?: TItem[];
    readonly explain?: boolean;
    readonly filterCategory?: string;
    readonly filterTags?: string[];
}): GenericRecommendation<TItem, TUser>[];

/**
 * Randomly splits a dataset of interactions into training and testing sets.
 *
 * @param interactions The full dataset of interactions.
 * @param trainRatio The proportion of interactions to assign to the training set (between 0.0 and 1.0).
 * @returns An object containing the train and test interaction arrays.
 */
declare function splitRandom(interactions: Interaction[], trainRatio: number): {
    train: Interaction[];
    test: Interaction[];
};
/**
 * Splits a dataset of interactions chronologically into training and testing sets.
 *
 * @param interactions The full dataset of interactions.
 * @param trainRatio The proportion of interactions to assign to the training set (between 0.0 and 1.0).
 * @returns An object containing the train and test interaction arrays.
 */
declare function splitTemporal(interactions: Interaction[], trainRatio: number): {
    train: Interaction[];
    test: Interaction[];
};
/**
 * Splits a dataset of interactions by holding out a proportion of interactions for each user.
 * Ensures that users with interactions have at least one interaction in the training set.
 *
 * @param interactions The full dataset of interactions.
 * @param trainRatio The proportion of interactions to assign to the training set (between 0.0 and 1.0).
 * @returns An object containing the train and test interaction arrays.
 */
declare function splitUserHoldout(interactions: Interaction[], trainRatio: number): {
    train: Interaction[];
    test: Interaction[];
};

/**
 * Calculates Precision@K for a user's recommendations.
 * Precision@K = (Relevant items in top K recommendations) / K.
 *
 * @param recommendedItems Sorted array of recommended item IDs.
 * @param testItems Set of actual item IDs the user interacted with in the test set.
 * @param k The value of K.
 * @returns Precision score between 0.0 and 1.0.
 */
declare function calculatePrecision(recommendedItems: string[], testItems: Set<string>, k: number): number;
/**
 * Calculates Recall@K for a user's recommendations.
 * Recall@K = (Relevant items in top K recommendations) / (Total relevant items in test set).
 *
 * @param recommendedItems Sorted array of recommended item IDs.
 * @param testItems Set of actual item IDs the user interacted with in the test set.
 * @param k The value of K.
 * @returns Recall score between 0.0 and 1.0.
 */
declare function calculateRecall(recommendedItems: string[], testItems: Set<string>, k: number): number;
/**
 * Calculates NDCG@K (Normalized Discounted Cumulative Gain) for a user's recommendations.
 *
 * @param recommendedItems Sorted array of recommended item IDs.
 * @param testItems Set of actual item IDs the user interacted with in the test set.
 * @param k The value of K.
 * @returns NDCG score between 0.0 and 1.0.
 */
declare function calculateNDCG(recommendedItems: string[], testItems: Set<string>, k: number): number;
/**
 * Calculates Root Mean Squared Error (RMSE) for predicted ratings.
 *
 * @param predictions List of objects containing actual and predicted ratings.
 * @returns RMSE score, or null if no predictions are provided.
 */
declare function calculateRMSE(predictions: {
    actual: number;
    predicted: number;
}[]): number | null;
/**
 * Calculates Mean Absolute Error (MAE) for predicted ratings.
 *
 * @param predictions List of objects containing actual and predicted ratings.
 * @returns MAE score, or null if no predictions are provided.
 */
declare function calculateMAE(predictions: {
    actual: number;
    predicted: number;
}[]): number | null;
/**
 * Calculates MAP@K (Mean Average Precision) for a user's recommendations.
 *
 * @param recommendedItems Sorted array of recommended item IDs.
 * @param testItems Set of actual item IDs the user interacted with in the test set.
 * @param k The value of K.
 * @returns Average Precision score between 0.0 and 1.0.
 */
declare function calculateMAP(recommendedItems: string[], testItems: Set<string>, k: number): number;
/**
 * Calculates MRR@K (Mean Reciprocal Rank) for a user's recommendations.
 *
 * @param recommendedItems Sorted array of recommended item IDs.
 * @param testItems Set of actual item IDs the user interacted with in the test set.
 * @param k The value of K.
 * @returns Reciprocal Rank score between 0.0 and 1.0.
 */
declare function calculateMRR(recommendedItems: string[], testItems: Set<string>, k: number): number;
/**
 * Calculates Intra-List Diversity@K for a list of recommended items.
 * Measures average dissimilarity (1 - cosine similarity) between all pairs of items.
 *
 * @param recommendedItems Sorted array of recommended item IDs.
 * @param matrix The sparse interaction matrix.
 * @param k The value of K.
 * @returns Diversity score between 0.0 and 1.0.
 */
declare function calculateDiversity(recommendedItems: string[], matrix: any, k: number): number;
/**
 * Calculates Novelty@K (Mean Self-Information) for a list of recommended items.
 * Measures information content of items based on their global popularity in the training catalog.
 *
 * @param recommendedItems Sorted array of recommended item IDs.
 * @param matrix The sparse interaction matrix.
 * @param k The value of K.
 * @returns Novelty score.
 */
declare function calculateNovelty(recommendedItems: string[], matrix: any, k: number): number;
/**
 * Calculates Serendipity@K for a list of recommended items.
 * Measures the unexpectedness of relevant items in the recommendations list.
 *
 * @param recommendedItems Sorted array of recommended item IDs.
 * @param testItems Set of actual item IDs the user interacted with in the test set.
 * @param matrix The sparse interaction matrix.
 * @param k The value of K.
 * @returns Serendipity score.
 */
declare function calculateSerendipity(recommendedItems: string[], testItems: Set<string>, matrix: any, k: number): number;

/**
 * Configuration options for the evaluation runner.
 */
interface EvaluationOptions {
    /** The value of K for Precision@K, Recall@K, and NDCG@K. Defaults to 10. */
    readonly topK?: number;
    /** Recommendation options passed to recommender.recommend() during evaluation. */
    readonly strategyOptions?: RecommendationOptions;
}
/**
 * Represents the results of the evaluation.
 */
interface EvaluationResult {
    /** Root Mean Squared Error of the predicted ratings, or null if no ratings were predicted. */
    readonly rmse: number | null;
    /** Mean Absolute Error of the predicted ratings, or null if no ratings were predicted. */
    readonly mae: number | null;
    /** Mean Precision across all test users. */
    readonly precision: number;
    /** Mean Recall across all test users. */
    readonly recall: number;
    /** Mean Normalized Discounted Cumulative Gain across all test users. */
    readonly ndcg: number;
    /** Item coverage ratio (unique recommended items in Top-K / total unique items in training set). */
    readonly coverage: number;
    /** Mean Average Precision across all test users. */
    readonly map: number;
    /** Mean Reciprocal Rank across all test users. */
    readonly mrr: number;
    /** Mean Intra-List Diversity across all test users. */
    readonly diversity: number;
    /** Mean Novelty across all test users. */
    readonly novelty: number;
    /** Mean Serendipity across all test users. */
    readonly serendipity: number;
}
/**
 * Runs an offline evaluation on a recommender instance using training and testing datasets.
 * Automatically saves and restores the recommender's original state.
 *
 * @param recommender The NanoRecommender instance to evaluate.
 * @param trainData The training set of interactions.
 * @param testData The testing set of interactions.
 * @param options Configuration options for the evaluation process.
 * @returns The evaluation results.
 */
declare function evaluate(recommender: NanoRecommender, trainData: Interaction[], testData: Interaction[], options?: EvaluationOptions): EvaluationResult;
/**
 * Compares the performance of different recommendation strategies on the same dataset.
 *
 * @param recommender The NanoRecommender instance to evaluate.
 * @param trainData The training set of interactions.
 * @param testData The testing set of interactions.
 * @param strategies Array of strategies to compare.
 * @param options Evaluation options (excluding strategyOptions, as they are overridden).
 * @returns A record mapping strategy name to its EvaluationResult.
 */
declare function compareStrategies(recommender: NanoRecommender, trainData: Interaction[], testData: Interaction[], strategies: ("item-based" | "user-based" | "hybrid" | "content-based")[], options?: Omit<EvaluationOptions, "strategyOptions">): Record<string, EvaluationResult>;

/**
 * Definition of the parameter search space for tuning.
 * Each parameter has an array of possible values to try.
 */
interface ParameterGrid {
    readonly k?: number[];
    readonly similarityThreshold?: number[];
    readonly minIntersectionSize?: number[];
    readonly hybridAlpha?: number[];
    readonly strategy?: ("item-based" | "user-based" | "hybrid" | "content-based")[];
    readonly [key: string]: any[] | undefined;
}
/**
 * Configuration options for the tuning process.
 */
interface TuningOptions {
    /** The target metric to optimize. Defaults to "ndcg". */
    readonly metric?: "precision" | "recall" | "ndcg" | "map" | "mrr" | "diversity" | "novelty" | "serendipity" | "coverage" | "rmse" | "mae";
    /** The value of K for recommendation evaluation. Defaults to 10. */
    readonly topK?: number;
    /** Whether a higher metric value is better. Defaults to true (except for rmse and mae). */
    readonly higherIsBetter?: boolean;
}
/**
 * Represent a single trial in the tuning process.
 */
interface TuningTrial {
    readonly parameters: Record<string, any>;
    readonly score: number | null;
    readonly result: EvaluationResult;
}
/**
 * Represents the final results of hyperparameter tuning.
 */
interface TuningResult {
    /** The best parameter combination found. */
    readonly bestParameters: Record<string, any> | null;
    /** The best score achieved, or null if no trial returned a valid score. */
    readonly bestScore: number | null;
    /** List of all trials run during the search. */
    readonly trials: TuningTrial[];
}
/**
 * Runs hyperparameter tuning using Grid Search to find the best configuration.
 *
 * @param recommender The NanoRecommender instance to evaluate.
 * @param trainData The training interactions dataset.
 * @param testData The test interactions dataset.
 * @param parameterGrid The grid of parameters and values to explore.
 * @param options Tuning configurations including metric choice.
 * @returns The tuning results.
 */
declare function tune(recommender: NanoRecommender, trainData: Interaction[], testData: Interaction[], parameterGrid: ParameterGrid, options?: TuningOptions): TuningResult;

export { type CacheStats, type ContentBasedRecommendationOptions, type EvaluationOptions, type EvaluationResult, type ExplanationFormatter, type GenericInteraction, type GenericRecommendation, type GenericRecommendationReason, type Interaction, InvalidInteractionError, type ItemBasedRecommendationOptions, NanoRecommender, type NanoRecommenderConfig, NanoRecommenderWorker, PRESETS, type ParameterGrid, type Recommendation, type RecommendationOptions, RecommendationQueryBuilder, type RecommendationReason, RecommenderError, type RecommenderMetrics, type RecommenderState, type RecommenderStats, type SerializedMatrixState, type SerializedTransitionState, type SessionRecommendationOptions, SessionRecommendationQueryBuilder, SimilarityCache, type SimilarityFunction, SparseMatrix, type SparseMatrixStorage, type TuningOptions, type TuningResult, type TuningTrial, type UserBasedRecommendationOptions, type UserVector, ValidationError, calculateDiversity, calculateDotProduct, calculateMAE, calculateMAP, calculateMRR, calculateMagnitude, calculateNDCG, calculateNovelty, calculatePrecision, calculateRMSE, calculateRecall, calculateSerendipity, compareStrategies, computeContentSimilarity, cosineSimilarity, evaluate, getMostPurchased, getMostRated, getMostViewed, getSortedKeys, getWasmMinVectorSize, getWasmStrategy, hasOverlapSorted, intersectionSize, invalidateMagnitudeCache, invalidateSortedKeysCache, isWasmLoaded, jaccardSimilarity, loadWasm, normalizeVector, pearsonCorrelation, recommendContentBased, recommendContentBasedForVector, recommendForUser, recommendForUserVector, recommendFromSimilarUsers, recommendSessionSimilarity, recommendSessionTransition, setWasmEnabled, setWasmMinVectorSize, setWasmStrategy, sharedItems, shouldWasmAccelerate, splitRandom, splitTemporal, splitUserHoldout, tune };
