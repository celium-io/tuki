function morning(monday: boolean) {
  const wake = new Date();
  wake.setDate(wake.getDate() + (monday ? 7 - ((wake.getDay() + 6) % 7) : 1));
  wake.setHours(9, 0, 0, 0);
  return wake.getTime();
}

export const snoozeOptions = [
  { label: "In 1 hour", command: "Snooze for 1 hour", until: () => Date.now() + 3600000 },
  { label: "In 24 hours", command: "Snooze for 24 hours", until: () => Date.now() + 86400000 },
  {
    label: "Tomorrow at 9 AM",
    command: "Snooze until tomorrow at 9 AM",
    until: () => morning(false),
  },
  {
    label: "Next Monday at 9 AM",
    command: "Snooze until next Monday at 9 AM",
    until: () => morning(true),
  },
  { label: "Until I wake it", command: "Snooze indefinitely", until: () => null },
];
