import { endpoint, getProfile } from '../lib/github.js';

export default endpoint(['user'], 6, getProfile);
