// onnxruntime-web ships types that are not exposed through its package "exports"
// map, so TypeScript cannot see them. The module is used through a small,
// well-known API (env, Tensor, InferenceSession) in src/utils/aiDetect.ts.
declare module 'onnxruntime-web';
