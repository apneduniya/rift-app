/** One-line logger for the simulator; never logs message text, tokens or numbers. */
export type Logger = (line: string) => void;

export const stdoutLogger: Logger = (line) => {
  process.stdout.write(`[wa-sim] ${line}\n`);
};

export const silentLogger: Logger = () => undefined;
