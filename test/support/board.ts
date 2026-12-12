import { writeFileSync } from "node:fs";
import { join } from "node:path";
export function visualFixture(directory: string) {
  const executable = join(directory, "read-board");
  const calls = join(directory, "visual-calls");
  const value = {
    pages: [
      {
        frame: 1,
        heading: "The triangle",
        body: "The base is $4$ and the height is $3$.\n\n$$\nA = \\frac{1}{2} \\cdot 4 \\cdot 3 = 6.\n$$",
        figure: {
          alt: "The shaded triangle on the grid",
          left: 70,
          top: 70,
          right: 940,
          bottom: 940,
        },
      },
    ],
    skipped: "",
  };
  const events = [
    { type: "thread.started" },
    { type: "turn.started" },
    { type: "item.completed", item: { type: "agent_message", text: JSON.stringify(value) } },
    { type: "turn.completed", usage: { input_tokens: 20, output_tokens: 32 } },
  ];
  const code = [
    "#!" + process.execPath,
    "const fs = require('node:fs');",
    "const input = fs.readFileSync(0,'utf8');",
    "if (!input.includes('base') || !process.argv.includes('-i')) process.exit(3);",
    "fs.appendFileSync(" + JSON.stringify(calls) + ",'read\\n');",
    "for(const e of " + JSON.stringify(events) + ") console.log(JSON.stringify(e));",
  ];
  writeFileSync(executable, code.join("\n") + "\n", { mode: 0o700, flag: "wx" });
  return { calls, visualReader: { executable, model: "synthetic" } };
}
export const captions =
  "WEBVTT\n\n00:00.000 --> 00:08.000\nThe triangle has base four and height three. Multiply and divide by two.\n";

export function mediaFixture(folder: string) {
  const tracks = {
    format: { duration: "8" },
    streams: [{ codec_type: "audio" }, { codec_type: "video", width: 960, height: 540 }],
  };
  writeFileSync(
    join(folder, "ffprobe"),
    "#!/bin/sh\nprintf '%s\\n' '" + JSON.stringify(tracks) + "'\n",
    { mode: 0o700 },
  );
  const jpeg =
    "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AP7//2Q==";
  const code = [
    "#!" + process.execPath,
    "const last=process.argv.at(-1);",
    "if(last==='pipe:1')process.stdout.write(Buffer.alloc(160*90*4,230).fill(30,200,700));",
    "if(last==='-'&&process.argv.includes('mjpeg'))process.stdout.write(Buffer.from('" +
      jpeg +
      "','base64'));",
  ];
  writeFileSync(join(folder, "ffmpeg"), code.join("\n") + "\n", { mode: 0o700 });
}
