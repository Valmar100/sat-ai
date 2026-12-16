export const httpError = (status, message, code) => Object.assign(new Error(message), { status, code });
export const usd = (cents) => (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });
