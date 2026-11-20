export const LEARNING_USER_ID = 'knowvia-local-learning'
const prefix = 'knowvia-agent-learning:'

export function getStore(key: string): string | null {
  if (key === 'userId') return LEARNING_USER_ID
  return localStorage.getItem(prefix + key)
}
export function setStore(key: string, value: string) {
  localStorage.setItem(prefix + key, value)
}
export function delStore(key: string) {
  localStorage.removeItem(prefix + key)
}
