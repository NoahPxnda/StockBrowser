// The AI SDKs the main process uses (bundled into plugin/vendor/ai/sdks.js by tools/vendor.js).
const { Anthropic } = require('@anthropic-ai/sdk');
const { OpenAI } = require('openai');

module.exports = { Anthropic, OpenAI };
