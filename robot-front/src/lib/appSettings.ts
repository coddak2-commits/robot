const SOUND_KEY = 'soundEnabled';
const NOTIFICATIONS_KEY = 'notificationsEnabled';
export function isNotificationsEnabled(): boolean {
  return localStorage.getItem(NOTIFICATIONS_KEY) !== 'false';
}
export function setNotificationsEnabled(enabled: boolean): void {
  localStorage.setItem(NOTIFICATIONS_KEY, String(enabled));
}
export function isSoundEnabled(): boolean {
  return localStorage.getItem(SOUND_KEY) !== 'false';
}
export function setSoundEnabled(enabled: boolean): void {
  localStorage.setItem(SOUND_KEY, String(enabled));
}
