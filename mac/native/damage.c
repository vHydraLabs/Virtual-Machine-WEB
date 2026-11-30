#include <stddef.h>
#include <stdint.h>
#include <string.h>

enum { TILE_WIDTH = 64, TILE_HEIGHT = 16 };

static int tile_changed(const uint8_t *current, const uint8_t *previous,
                        int pitch, int rows, size_t line_bytes) {
    for (int row = 0; row < rows; ++row) {
        if (memcmp(current, previous, line_bytes)) return 1;
        current += pitch;
        previous += pitch;
    }
    return 0;
}

static void write16(uint8_t *to, unsigned value) {
    to[0] = (uint8_t)(value >> 8);
    to[1] = (uint8_t)value;
}

static size_t write_rect(uint8_t *out, const uint8_t *src, int pitch, int bpp,
                         int x, int y, int width, int height) {
    write16(out, x);
    write16(out + 2, y);
    write16(out + 4, width);
    write16(out + 6, height);
    size_t bytes = (size_t)width * bpp;
    src += (size_t)y * pitch + (size_t)x * bpp;
    if (bytes == (size_t)pitch) {
        memcpy(out + 8, src, bytes * height);
    } else {
        for (int row = 0; row < height; ++row)
            memcpy(out + 8 + row * bytes, src + (size_t)row * pitch, bytes);
    }
    return 8 + bytes * height;
}

/* Keep the allocation bound with the encoder so both use the same tile size. */
size_t damage_capacity(int width, int height, int bpp) {
    size_t columns = (width + TILE_WIDTH - 1) / TILE_WIDTH;
    size_t rows = (height + TILE_HEIGHT - 1) / TILE_HEIGHT;
    return (size_t)width * height * bpp + columns * rows * 8;
}

size_t pack_damage_tiles(const uint8_t *current, const uint8_t *previous, uint8_t *out,
                         int width, int height, int pitch, int bpp, int first_frame) {
    if (first_frame)
        return write_rect(out, current, pitch, bpp, 0, 0, width, height);
    size_t used = 0;
    for (int y = 0; y < height; y += TILE_HEIGHT) {
        int rows = height - y < TILE_HEIGHT ? height - y : TILE_HEIGHT;
        int start = -1;
        for (int x = 0; x < width; x += TILE_WIDTH) {
            int cols = width - x < TILE_WIDTH ? width - x : TILE_WIDTH;
            size_t offset = (size_t)y * pitch + (size_t)x * bpp;
            if (tile_changed(current + offset, previous + offset, pitch, rows, (size_t)cols * bpp)) {
                if (start < 0) start = x;
            } else if (start >= 0) {
                used += write_rect(out + used, current, pitch, bpp, start, y, x - start, rows);
                start = -1;
            }
        }
        if (start >= 0)
            used += write_rect(out + used, current, pitch, bpp, start, y, width - start, rows);
    }
    return used;
}
