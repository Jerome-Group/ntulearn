import type { Frame } from "playwright";

export async function play(frame: Frame) {
  const video = frame.locator("video");
  const play = frame
    .getByRole("button", { name: /^play(?: recording| video|,|$)/i })
    .or(
      frame.locator(
        '[title^="Play clip" i],[aria-label^="Play clip" i],[aria-label="Play" i],[title="Play" i],[aria-label^="Play," i]',
      ),
    )
    .filter({ visible: true })
    .first();
  await play.waitFor({ timeout: 6000 }).catch(() => {});
  if (frame.url() === "about:blank") await frame.page().waitForTimeout(1600);
  if (await play.isVisible()) await play.click({ timeout: 5000 });
  for (let i = 0; i < 25; i++) {
    await frame.page().waitForTimeout(350);
    const state = await video.evaluateAll((nodes) =>
      nodes
        .filter((v): v is HTMLVideoElement => v instanceof HTMLVideoElement)
        .map((v) => ({
          paused: v.paused,
          time: v.currentTime,
          duration: v.duration,
          width: v.videoWidth,
          height: v.videoHeight,
          captions: Array.from(v.textTracks).some((t) =>
            ["subtitles", "captions"].includes(t.kind),
          ),
        })),
    );
    const playing = state.find(
      (v) => v.time > 0.1 && v.width > 0 && v.duration > 0 && Number.isFinite(v.duration),
    );
    if (
      (i === 10 || i === 20) &&
      !playing &&
      state.length &&
      state.every((v) => v.paused && v.time === 0) &&
      (await play.isVisible())
    )
      await play.click({ timeout: 4000 });
    if (playing)
      return {
        duration: playing.duration,
        streams: state.length,
        played: true,
        width: playing.width,
        height: playing.height,
        captions: playing.captions,
      };
  }
  return { played: false, streams: await video.count() };
}
