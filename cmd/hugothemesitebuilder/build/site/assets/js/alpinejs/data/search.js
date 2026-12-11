const escapeHTML = (s) =>
	String(s ?? '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const highlight = (text, query) => {
	const safe = escapeHTML(text);
	const terms = (query ?? '')
		.replace(/"/g, ' ')
		.trim()
		.split(/\s+/)
		.filter((t) => t.length >= 2)
		.sort((a, b) => b.length - a.length);
	if (!terms.length || !safe) return safe;
	const re = new RegExp(`(${terms.map(escapeRegex).join('|')})`, 'gi');
	return safe.replace(re, '<mark class="search-highlight">$1</mark>');
};

const formatStars = (n) => {
	if (!n) return '';
	if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k`;
	return String(n);
};

const formatDuration = (ms) => `${ms.toFixed(1)} ms`;

const activeCutoffDate = () => {
	const d = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);
	return d.toISOString().slice(0, 10);
};

const STAR_OPTIONS = [
	{ label: 'Any ★', value: 0 },
	{ label: '100+ ★', value: 100 },
	{ label: '500+ ★', value: 500 },
	{ label: '1k+ ★', value: 1000 },
];

const PAGE_SIZE = 24;
const INITIAL_TAG_COUNT = 12;

export const search = (Alpine, clientURL) => {
	const baseURL = clientURL ? clientURL.slice(0, clientURL.lastIndexOf('/') + 1) : '/_search/';

	let clientPromise = null;
	let indexMeta = null;
	let allEntriesPromise = null;

	const fetchJSON = async (path) => {
		const res = await fetch(baseURL + path);
		if (!res.ok) throw new Error(`search fetch ${path}: ${res.status}`);
		return res.json();
	};

	const getClient = () => {
		if (!clientPromise && clientURL) {
			clientPromise = import(clientURL).then(async ({ createSearch }) => {
				const s = createSearch();
				indexMeta = await s.init();
				return s;
			});
		}
		return clientPromise;
	};

	// Loads all theme records + meta once when browsing purely by meta filters (e.g. "500+ ★" with empty query).
	const getAllEntries = async () => {
		if (!allEntriesPromise) {
			allEntriesPromise = (async () => {
				await getClient();
				if (!indexMeta) return [];

				const loadAll = async (inline, buckets) => {
					if (inline) return inline;
					if (!buckets?.length) return [];
					const parts = await Promise.all(buckets.map((f) => fetchJSON(f)));
					return parts.flat();
				};

				const [records, metas] = await Promise.all([
					loadAll(indexMeta.records, indexMeta.recordBuckets),
					loadAll(indexMeta.meta, indexMeta.metaBuckets),
				]);

				const out = [];
				for (let i = 0; i < records.length; i++) {
					const [url] = indexMeta.pages[i] ?? [''];
					const [, , title, snippet] = records[i];
					out.push({
						id: i,
						url,
						title,
						snippet,
						score: 1.0,
						meta: metas[i] ?? null,
					});
				}
				return out;
			})();
		}
		return allEntriesPromise;
	};

	const toCard = (hit, query) => {
		const m = hit.meta ?? {};
		const stars = Number(m.stars) || 0;
		const updated = typeof m.updated === 'string' ? m.updated : '';
		return {
			id: hit.id,
			url: hit.url,
			title: hit.title,
			titleHTML: highlight(hit.title, query),
			snippetHTML: hit.snippet ? highlight(hit.snippet, query) : '',
			thumb: m.thumb || '',
			stars,
			starsLabel: formatStars(stars),
			demo: m.demo || '',
			updated,
			updatedMonth: updated ? updated.slice(0, 7) : '',
			tags: Array.isArray(m.tags) ? m.tags : [],
			score: hit.score ?? 0,
		};
	};

	return {
		query: '',
		open: false,
		loading: false,
		results: [],
		shown: PAGE_SIZE,
		searchTime: '',
		totalIndexed: 0,
		allTags: [],
		selectedTags: [],
		showAllTags: false,
		initialTagCount: INITIAL_TAG_COUNT,
		starOptions: STAR_OPTIONS,
		minStars: 0,
		onlyDemo: false,
		onlyActive: false,
		sortBy: 'relevance',
		seq: 0,

		get visibleTags() {
			if (this.showAllTags) return this.allTags;
			const top = this.allTags.slice(0, this.initialTagCount);
			const topNames = new Set(top.map((t) => t.name));
			const extraSelected = this.allTags.filter((t) => !topNames.has(t.name) && this.selectedTags.includes(t.name));
			return [...top, ...extraSelected];
		},

		get displayed() {
			return this.results.slice(0, this.shown);
		},

		get hasActiveFilters() {
			return this.selectedTags.length > 0 || this.minStars > 0 || this.onlyDemo || this.onlyActive;
		},

		get hasActiveSearch() {
			return Boolean(this.query.trim()) || this.hasActiveFilters;
		},

		get statusText() {
			const n = this.results.length;
			return `${n} theme${n === 1 ? '' : 's'}`;
		},

		init() {
			Alpine.bind(this.$root, this.root);
			return this.$nextTick(() => {
				this.$watch('query', () => this.runSearch());
				this.$watch('sortBy', () => this.runSearch());
			});
		},

		toggleOpen() {
			if (this.open) {
				this.close();
				return;
			}
			this.resetAll();
			this.open = true;
			this.prepare();
			this.$nextTick(() => this.$refs.input?.focus());
		},

		close() {
			if (!this.open) return;
			this.open = false;
			setTimeout(() => {
				if (!this.open) this.resetAll();
			}, 250);
		},

		async prepare() {
			const client = await getClient();
			if (!client) return;
			if (indexMeta?.pages) {
				this.totalIndexed = indexMeta.pages.length;
			}
			if (!this.allTags.length) {
				const facets = await client.filters();
				const tagCounts = facets.tags ?? {};
				this.allTags = Object.entries(tagCounts)
					.filter(([, count]) => count >= 5)
					.map(([name, count]) => ({ name, count }))
					.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
			}
			if (this.hasActiveSearch) {
				this.runSearch();
			}
		},

		isTagSelected(name) {
			return this.selectedTags.includes(name);
		},

		toggleTag(name) {
			if (this.selectedTags.includes(name)) {
				this.selectedTags = this.selectedTags.filter((t) => t !== name);
			} else {
				this.selectedTags = [...this.selectedTags, name];
			}
			this.runSearch();
		},

		setMinStars(val) {
			this.minStars = val;
			this.runSearch();
		},

		toggleDemo() {
			this.onlyDemo = !this.onlyDemo;
			this.runSearch();
		},

		toggleActive() {
			this.onlyActive = !this.onlyActive;
			this.runSearch();
		},

		resetAll() {
			this.seq++;
			this.query = '';
			this.selectedTags = [];
			this.showAllTags = false;
			this.minStars = 0;
			this.onlyDemo = false;
			this.onlyActive = false;
			this.sortBy = 'relevance';
			this.results = [];
			this.shown = PAGE_SIZE;
			this.searchTime = '';
		},

		showMore() {
			this.shown += PAGE_SIZE;
		},

		async runSearch() {
			const current = ++this.seq;
			const query = this.query.trim();

			if (!this.hasActiveSearch) {
				this.results = [];
				this.shown = PAGE_SIZE;
				this.searchTime = '';
				return;
			}

			this.loading = true;
			const start = performance.now();

			try {
				const client = await getClient();
				if (!client) return;

				let hits;
				if (query || this.selectedTags.length > 0) {
					const opts = { limit: 1000 };
					if (this.selectedTags.length > 0) {
						// Use the first tag in Hugo's native facet index, then intersect additional tags.
						opts.filters = { tags: [this.selectedTags[0]] };
					}
					const res = await client.search(query, opts);
					hits = res.results;
				} else {
					hits = await getAllEntries();
				}

				if (current !== this.seq) return;

				const extraTags = this.selectedTags.slice(1);
				const cutoff = this.onlyActive ? activeCutoffDate() : '';
				const filtered = [];

				for (let i = 0; i < hits.length; i++) {
					const hit = hits[i];
					const m = hit.meta ?? {};
					if (this.minStars > 0 && (Number(m.stars) || 0) < this.minStars) continue;
					if (this.onlyDemo && !m.demo) continue;
					if (this.onlyActive && (!m.updated || m.updated < cutoff)) continue;
					if (extraTags.length) {
						const htags = Array.isArray(m.tags) ? m.tags : [];
						let ok = true;
						for (let k = 0; k < extraTags.length; k++) {
							if (!htags.includes(extraTags[k])) {
								ok = false;
								break;
							}
						}
						if (!ok) continue;
					}
					filtered.push(toCard(hit, query));
				}

				const mode = this.sortBy === 'relevance' && !query ? 'stars' : this.sortBy;
				if (mode === 'stars') {
					filtered.sort((a, b) => b.stars - a.stars || b.updated.localeCompare(a.updated));
				} else if (mode === 'updated') {
					filtered.sort((a, b) => b.updated.localeCompare(a.updated) || b.stars - a.stars);
				}

				this.results = filtered;
				this.shown = PAGE_SIZE;
				this.searchTime = formatDuration(performance.now() - start);
			} finally {
				if (current === this.seq) this.loading = false;
			}
		},

		root: {
			['@click']() {
				if (!this.open) this.toggleOpen();
			},
			['@search-toggle.window']() {
				this.toggleOpen();
			},
			['@keydown.slash.window.prevent']() {
				this.toggleOpen();
			},
		},
	};
};
