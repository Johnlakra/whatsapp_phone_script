'use strict';

const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const DATA_DIR = path.join(ROOT, 'data');

module.exports = {
    ROOT,
    DATA_DIR,
    SETTINGS_FILE: path.join(ROOT, 'config', 'settings.json'),
    PROFILE_DIR: path.join(ROOT, 'browser-profile'),
    CONTACTS_FILE: path.join(DATA_DIR, 'contacts.json'),
    SEND_LOG_FILE: path.join(DATA_DIR, 'send-log.json'),
    MESSAGES_FILE: path.join(DATA_DIR, 'messages.json'),
    IMAGE_META_FILE: path.join(DATA_DIR, 'image.json'),
    REPORT_FILE: path.join(DATA_DIR, 'report.json'),
};
