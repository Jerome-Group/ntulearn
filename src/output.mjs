// An immediate exit can truncate queued pipe output.
export function writeLine(stream, line) {
  return new Promise((written, failed) => {
    stream.write(`${line}\n`, (error) => (error ? failed(error) : written()));
  });
}
