# 16-bit BIOS guest for the browser video benchmark. A complete VBE page is
# 36 banks at 1024x768 BGR24. Give each frame a new stripe as well as a page
# number, so sampling twice after two flips still sees distinct guest pixels.
.code16
.intel_syntax noprefix
.text
.global _start
_start:
    cli
    xor ax, ax
    mov ss, ax
    mov sp, 0x7c00
    sti
    mov ax, 0x4f02
    mov bx, 0x0118
    int 0x10
    mov ax, 0xa000
    mov es, ax
    cld

.if FLIP
    mov si, 36
fill_page:
    mov dx, 0x1ce
    mov ax, 5
    out dx, ax
    inc dx
    mov ax, si
    out dx, ax
    xor di, di
    mov ax, 0x7777
    mov cx, 0x8000
    rep stosw
    inc si
    cmp si, 72
    jb fill_page
.endif
    mov al, 0x36
    out 0x43, al
    # Avoid locking every 60/120 Hz sample to the same VGA page.
    mov ax, 5210
    out 0x40, al
    mov al, ah
    out 0x40, al
    xor si, si
    xor bp, bp
frame:
.if FLIP
    xor si, 1
    mov dx, 0x1ce
    mov ax, 5
    out dx, ax
    inc dx
    imul ax, si, 36
    out dx, ax
.endif
    inc bp
    mov ax, bp
    xor di, di
    mov cx, 0x2000
    rep stosw
.if FLIP
    mov dx, 0x1ce
    mov ax, 9
    out dx, ax
    inc dx
    imul ax, si, 768
    out dx, ax
.endif
    hlt
    jmp frame
.org 510
.word 0xaa55
