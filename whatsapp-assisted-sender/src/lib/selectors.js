'use strict';

/**
 * Every WhatsApp Web selector in one place. WhatsApp changes its markup now
 * and then; when something stops being found, fix it here only.
 * Each list is tried as alternatives (first visible match wins).
 */
module.exports = {
    loggedIn: ['#pane-side', '[aria-label="Chat list"]', '[data-testid="chat-list"]'],
    qrCode: ['canvas[aria-label*="Scan" i]', 'div[data-ref] canvas', '[data-testid="qrcode"]'],

    composeBox: [
        'footer div[contenteditable="true"][role="textbox"]',
        'footer div[contenteditable="true"]',
    ],

    attachButton: [
        'button[aria-label="Attach"]',
        'div[role="button"][aria-label="Attach"]',
        '[title="Attach"]',
        'span[data-icon="plus-rounded"]',
        'span[data-icon="plus"]',
        'span[data-icon="attach-menu-plus"]',
        'span[data-icon="clip"]',
    ],

    // Hidden file input behind "Photos & videos".
    photoInput: 'input[type="file"][accept*="image"]',

    // Photo preview screen.
    captionBox: [
        'div[contenteditable="true"][aria-label*="caption" i]',
        'div[contenteditable="true"][aria-placeholder*="caption" i]',
        'div[data-testid="media-caption-input-container"] div[contenteditable="true"]',
    ],
    mediaSendButton: [
        'div[role="button"][aria-label="Send"]',
        'button[aria-label="Send"]',
        'span[data-icon="send"]',
        'span[data-icon="wds-ic-send-filled"]',
    ],

    outgoingMessage: 'div.message-out',

    // Popup shown by web.whatsapp.com/send?phone=… for a number without WhatsApp.
    invalidNumberText: /phone number shared via url is invalid|isn.?t on whatsapp|not on whatsapp/i,

    // Anything that means: stop immediately.
    accountWarningText: /temporarily banned|account (is|has been) (banned|restricted|suspended)|can.?t send messages|restricted from sending|your account is (banned|restricted)/i,
};
