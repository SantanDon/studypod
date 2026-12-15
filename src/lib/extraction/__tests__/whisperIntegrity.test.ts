// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { verifiedWhisperFetch, checkWeight, whisperRevisions } from '../whisperIntegrity';

it('rejects altered, truncated and oversized downloads before returning weights', async () => {
  const hash = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  expect(await (await checkWeight(new Response('abc'), 3, hash)).text()).toBe('abc');
  await expect(checkWeight(new Response('abd'), 3, hash)).rejects.toThrow('integrity');
  await expect(checkWeight(new Response('ab'), 3, hash)).rejects.toThrow('Incomplete');
  await expect(checkWeight(new Response('abcd'), 3, hash)).rejects.toThrow('exceeds');
});

it('only accepts pinned speech weights and leaves other model requests alone', async () => {
  const download = vi.fn(async () => new Response(null, { status: 404 }));
  const fetchModel = verifiedWhisperFetch(download);
  for (const [name, revision] of Object.entries(whisperRevisions)) {
    const prefix = 'https://huggingface.co/' + name + '/resolve/';
    await expect(fetchModel(prefix + 'main/onnx/encoder_model_quantized.onnx')).rejects.toThrow('Unrecognized');
    await fetchModel(prefix + 'main/config.json');
    expect(download).toHaveBeenLastCalledWith(prefix + revision + '/config.json', undefined);
    const probe = await fetchModel(prefix + 'main/onnx/encoder_model_quantized.onnx', {
      cache: 'no-store', headers: { Range: 'bytes=0-0' },
    });
    expect(Number(probe.headers.get('Content-Length'))).toBeGreaterThan(10000000);
    await expect(fetchModel(prefix + revision + '/onnx/unexpected.onnx')).rejects.toThrow('Unrecognized');
    for (const file of ['encoder_model', 'decoder_model_merged']) {
      expect((await fetchModel(prefix + revision + '/onnx/' + file + '_quantized.onnx')).status).toBe(404);
    }
  }
  await fetchModel('/other');
  expect(download).toHaveBeenCalledTimes(7);
});
