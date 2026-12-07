const login = document.querySelector('#pi-login');
if (login) {
  const status = document.querySelector('#pi-status');
  let initialized = false;
  if (!window.Pi || typeof window.Pi.authenticate !== 'function') {
    status.textContent = 'Pi sign-in is unavailable in this browser. Open Scout in Pi Browser.';
    login.disabled = true;
  }
  login.addEventListener('click', async () => {
    login.disabled = true;
    status.textContent = 'Connecting to Pi…';
    try {
      if (!initialized) {
        window.Pi.init({version:'2.0',sandbox:login.dataset.sandbox==='true'});
        initialized = true;
      }
      const auth = await window.Pi.authenticate(['username'], () => {});
      const body = new URLSearchParams({token:auth.accessToken});
      const result = await fetch('/api/auth/pi/verify',{method:'POST',body});
      if (!result.ok) {
        const data = await result.json();
        status.textContent = data.error || 'Sign-in could not be verified.';
      } else window.location.assign('/work');
    } catch {
      status.textContent = 'Sign-in did not finish. Open Scout in Pi Browser and try again.';
    } finally { login.disabled = false; }
  });
}
const photo = document.querySelector('input[name="photo"]');
const preview = document.querySelector('#preview');
let photoUrl;
photo?.addEventListener('change', () => {
  if (photoUrl) URL.revokeObjectURL(photoUrl);
  const file = photo.files[0];
  const valid = !file || (['image/jpeg','image/png'].includes(file.type) && file.size<=5*1024*1024);
  photo.setCustomValidity(valid ? '' : 'Choose a JPEG or PNG up to 5 MB.');
  preview.hidden = !file || !valid;
  if (file && valid) {
    photoUrl = URL.createObjectURL(file);
    preview.src = photoUrl;
  }
});
