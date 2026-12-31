// One serial scratch arena per decode worker. No pointers survive reserve().
// Based in part on the work of the Independent JPEG Group.
#include <stdio.h>
#include <stdlib.h>
#include <math.h>
#include "jpeglib.h"
#include "jerror.h"
#include "jmemsys.h"

__attribute__((import_module("env"), import_name("fail"), noreturn))
void fail(int code);
__attribute__((import_module("env"), import_name("emitRows")))
void emit_rows(unsigned char *pixels, int y, int rows, int stride);
static void fatal(j_common_ptr c) { fail(c->err->msg_code == JERR_OUT_OF_MEMORY ? 2 : 1); }
static void warning(j_common_ptr c, int level) { if (level < 0) fail(1); }
// Grow beyond the initial data/stack pages. IJG pools, the JPEG input,
// resampling tables and the row ring all rewind together between images.
static size_t base, cursor, end;
static int locked;
static void *alloc(size_t bytes) {
    if (bytes > 536870912u - cursor) fail(2);
    size_t start = cursor;
    cursor = (cursor + bytes + 15u) & ~15u;
    if (cursor > end) {
        if (locked) fail(2);
        size_t pages = (cursor - end + 65535u) >> 16;
        if (__builtin_wasm_memory_grow(0, pages) != (end >> 16)) fail(2);
        end += pages << 16;
    }
    return (void *)start;
}

void *reserve(size_t bytes) {
    if (!base) base = end = __builtin_wasm_memory_size(0) << 16;
    cursor = base;
    return alloc(bytes);
}

// Reserve the session high-water mark once. A malformed input must never
// force memory.grow while the user is browsing.
void prepare(size_t bytes) {
    reserve(bytes);
    locked = 1;
}

// IJG's system memory hooks. Freeing an individual pool is unnecessary
// because an instance handles only one complete decode at a time.
void *jpeg_get_small(j_common_ptr c, size_t n) { return alloc(n); }
void *jpeg_get_large(j_common_ptr c, size_t n) { return alloc(n); }
void jpeg_free_small(j_common_ptr c, void *p, size_t n) {}
void jpeg_free_large(j_common_ptr c, void *p, size_t n) {}
long jpeg_mem_init(j_common_ptr c) { return 0; }
void jpeg_mem_term(j_common_ptr c) {}
long jpeg_mem_available(j_common_ptr c, long min, long max, long used) { return max; }
void jpeg_open_backing_store(j_common_ptr c, backing_store_ptr info, long bytes) { fail(2); }

typedef struct { int start, count; float *weights; } Span;
static double sinc(double x) {
    const double u = 3.141592653589793 * x;
    return u == 0 ? 1 : sin(u) / u;
}

static Span *taps(int src, int dst, int *maxRows) {
    double r = (double)src / dst;
    Span *table = alloc(dst * sizeof(Span));
    for (int i = 0; i < dst; ++i) {
        double x = (i + .5) * r - .5;
        int start = fmax(0, floor(x - 3*r) + 1);
        int end = fmin(src, ceil(x + 3*r));
        if (src == dst) { start = i; end = i + 1; }
        float *w = alloc((end - start) * sizeof(float));
        double sum = 0;
        for (int j = start; j < end; j++) {
            double t = (j - x) / r;
            sum += w[j-start] = sinc(t) * sinc(t / 3);
        }
        for (int j = start; j < end; j++) w[j-start] /= sum;
        table[i] = (Span){start, end - start, w};
        if (maxRows && *maxRows < end - start) *maxRows = end - start;
    }
    return table;
}

static unsigned char pixel(float f) {
    return f <= 0 ? 0 : f >= 255 ? 255 : (unsigned char)(f + .5f);
}

// Deliver small strips directly into the transferable output buffer. Each
// strip holds consecutive left rows followed by the corresponding right rows.
#define STRIP 32
static void flush_strip(unsigned char *strip, int y, int h) {
    int rows = y%STRIP + 1;
    if (rows == STRIP || y+1 == h) emit_rows(strip, y+1-rows, rows, h < STRIP ? h : STRIP);
}

void decode(unsigned char *data, int length, int sw, int sh, int w, int h) {
    struct jpeg_decompress_struct c;
    struct jpeg_error_mgr err;
    c.err = jpeg_std_error(&err);
    err.error_exit = fatal;
    err.emit_message = warning;
    jpeg_create_decompress(&c);
    jpeg_mem_src(&c, data, length);
    jpeg_read_header(&c, TRUE);
    if (sw != c.image_width || sh != c.image_height || w < 2 || w%2 ||
        w > sw || h < 1 || h > sh || w > 48000000/h) fail(1);
    c.out_color_space = JCS_RGB;
    jpeg_start_decompress(&c);
    if (c.output_width != sw || c.output_height != sh || c.output_components != 3) fail(1);
    int stride = h < STRIP ? h : STRIP;
    unsigned char *output = alloc(w*stride*4), *row = alloc(sw*3);
    int half = w/2;
    if (sw == w && sh == h) {
        for (int y = 0; y < h; y++) {
            if (jpeg_read_scanlines(&c, &row, 1) != 1) fail(1);
            for (int x = 0; x < w; x++) {
                unsigned char *p = output + 4*((x/half*stride + y%STRIP)*half + x%half);
                p[0] = row[3*x]; p[1] = row[3*x+1]; p[2] = row[3*x+2]; p[3] = 255;
            }
            flush_strip(output, y, h);
        }
    } else {
        int rows = 0;
        Span *xs = taps(sw/2, half, NULL), *ys = taps(sh, h, &rows);
        if ((double)rows*w*12 > 128*1024*1024) fail(2);
        float *ring = alloc(rows*w*3*sizeof(float));
        int next = 0;
        for (int y = 0; y < h; y++) {
            Span v = ys[y];
            while (next < v.start + v.count) {
                if (jpeg_read_scanlines(&c, &row, 1) != 1) fail(1);
                float *dst = ring + (next++ % rows)*w*3;
                for (int x = 0; x < w; x++) {
                    Span u = xs[x%half];
                    unsigned char *p = row + ((x/half)*(sw/2) + u.start)*3;
                    float a=0,b=0,d=0;
                    for (int i=0; i<u.count; i++,p+=3) {
                        float f = u.weights[i];
                        a+=p[0]*f; b+=p[1]*f; d+=p[2]*f;
                    }
                    *dst++=a; *dst++=b; *dst++=d;
                }
            }
            for (int x = 0; x < w; x++) {
                float a=0,b=0,d=0;
                for (int i=0; i<v.count; i++) {
                    float *p = ring + (((v.start+i)%rows)*w + x)*3;
                    float f = v.weights[i];
                    a+=p[0]*f; b+=p[1]*f; d+=p[2]*f;
                }
                unsigned char *p = output + 4*((x/half*stride + y%STRIP)*half + x%half);
                p[0]=pixel(a); p[1]=pixel(b); p[2]=pixel(d); p[3]=255;
            }
            flush_strip(output, y, h);
        }
    }
    jpeg_finish_decompress(&c);
    jpeg_destroy_decompress(&c);
}
