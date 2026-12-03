// ─────────────────────────────────────────────────────────────
// Shared particle background (used by the QR pages)
//
// Extracted from menu.js so the studio and the review bridge do
// not each carry their own copy. Kept subtle, paused when the tab
// is hidden, and disabled entirely for reduced motion.
// ─────────────────────────────────────────────────────────────

export function initParticles() {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const canvas = document.getElementById('particles-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    let w, h;
    const particles = [];

    function resize() {
        w = canvas.width = window.innerWidth;
        h = canvas.height = window.innerHeight;
    }
    resize();
    window.addEventListener('resize', resize);

    const count = Math.min(70, Math.floor((w * h) / 14000));
    for (let i = 0; i < count; i++) {
        particles.push({
            x: Math.random() * w,
            y: Math.random() * h,
            r: 1.2 + Math.random() * 2.4,
            dx: (Math.random() - 0.5) * 0.28,
            dy: (Math.random() - 0.5) * 0.28,
            o: 0.12 + Math.random() * 0.3,
            hue: 260 + Math.random() * 40
        });
    }

    let running = true;
    document.addEventListener('visibilitychange', () => { running = !document.hidden; });

    function draw() {
        if (running) {
            ctx.clearRect(0, 0, w, h);
            for (const p of particles) {
                p.x += p.dx;
                p.y += p.dy;
                if (p.x < 0) p.x = w;
                if (p.x > w) p.x = 0;
                if (p.y < 0) p.y = h;
                if (p.y > h) p.y = 0;
                ctx.beginPath();
                ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
                ctx.fillStyle = `hsla(${p.hue}, 70%, 65%, ${p.o})`;
                ctx.fill();
            }
        }
        requestAnimationFrame(draw);
    }
    draw();
}
