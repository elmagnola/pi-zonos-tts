process.stdin.resume();
process.stdin.on("end", () => {
  setTimeout(() => process.exit(0), 60000);
});
process.on("SIGTERM", () => process.exit(0));
