// Package as index.js for the SCF Event function (index.main).
exports.main = async event => (await import('./repository-wake.mjs')).handleWake(event);
