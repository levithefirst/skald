// Preloaded into a child server by the cold-wake test: an uncaught exception and an unhandled rejection after boot.
setTimeout(() => { throw new Error('boom: uncaught from a timer'); }, 700);
setTimeout(() => { Promise.reject(new Error('boom: unhandled rejection')); }, 800);
