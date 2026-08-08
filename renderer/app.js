document.getElementById('pingBtn').addEventListener('click', async () => {
  const r = await window.flipbook.ping();
  document.getElementById('status').textContent = r.ok ? 'IPC OK' : 'IPC FAIL';
});
