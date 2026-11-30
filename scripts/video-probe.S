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
    .macro dispi index, value
    mov dx, 0x1ce
    mov ax, \index
    out dx, ax
    inc dx
    mov ax, \value
    out dx, ax
    .endm
    dispi 4,0
    dispi 1,1920
    dispi 2,1080
    dispi 3,32
    dispi 4,1
    mov ax, 0xa000
    mov es, ax
    cld

.if FLIP
    mov si, 126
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
    cmp si,126
    jne fill_bank
    mov di, 0x9000
    mov cx, 0x3800
fill_bank:
    rep stosw
    inc si
    cmp si, 254
    jb fill_page
.endif
    mov al, 0x36
    out 0x43, al
    mov ax, 4972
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
    imul ax, si, 126
    out dx, ax
.endif
    inc bp
    mov ax, bp
    xor di, di
    .if FLIP
    imul di,si,0x9000
    .endif
    mov cx, 0x2000
    rep stosw
.if FLIP
    mov dx, 0x1ce
    mov ax, 9
    out dx, ax
    inc dx
    imul ax, si, 1080
    out dx, ax
.endif
    hlt
    jmp frame
.org 510
.word 0xaa55
