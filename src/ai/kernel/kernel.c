// Inner loop of the network evaluation with 128-bit SIMD. Rebuild with: npm run kernel
#include <wasm_simd128.h>

// out[j] += sum over i of x[i] * weights[i][j]; negative x count as zero when relu is set.
// Zero inputs are skipped, the others are taken eight at a time. n_out must be a multiple of 4.
__attribute__((export_name("accumulate")))
void accumulate(float *out, const float *x, int n_in, const float *weights, int n_out, int relu) {
  const float *col[8];
  float v[8];
  int k = 0;
  for (int i = 0; i < n_in; i++) {
    if (x[i] == 0 || (relu && x[i] < 0)) continue;
    v[k] = x[i];
    col[k++] = weights + i * n_out;
    if (k < 8) continue;
    k = 0;
    v128_t s0 = wasm_f32x4_splat(v[0]), s1 = wasm_f32x4_splat(v[1]), s2 = wasm_f32x4_splat(v[2]), s3 = wasm_f32x4_splat(v[3]);
    v128_t s4 = wasm_f32x4_splat(v[4]), s5 = wasm_f32x4_splat(v[5]), s6 = wasm_f32x4_splat(v[6]), s7 = wasm_f32x4_splat(v[7]);
    for (int j = 0; j < n_out; j += 4) {
      v128_t a = wasm_f32x4_mul(s0, wasm_v128_load(col[0] + j));
      v128_t b = wasm_f32x4_mul(s1, wasm_v128_load(col[1] + j));
      a = wasm_f32x4_add(a, wasm_f32x4_mul(s2, wasm_v128_load(col[2] + j)));
      b = wasm_f32x4_add(b, wasm_f32x4_mul(s3, wasm_v128_load(col[3] + j)));
      a = wasm_f32x4_add(a, wasm_f32x4_mul(s4, wasm_v128_load(col[4] + j)));
      b = wasm_f32x4_add(b, wasm_f32x4_mul(s5, wasm_v128_load(col[5] + j)));
      a = wasm_f32x4_add(a, wasm_f32x4_mul(s6, wasm_v128_load(col[6] + j)));
      b = wasm_f32x4_add(b, wasm_f32x4_mul(s7, wasm_v128_load(col[7] + j)));
      wasm_v128_store(out + j, wasm_f32x4_add(wasm_v128_load(out + j), wasm_f32x4_add(a, b)));
    }
  }
  for (int m = 0; m < k; m++) {
    v128_t s = wasm_f32x4_splat(v[m]);
    for (int j = 0; j < n_out; j += 4)
      wasm_v128_store(out + j, wasm_f32x4_add(wasm_v128_load(out + j), wasm_f32x4_mul(s, wasm_v128_load(col[m] + j))));
  }
}
