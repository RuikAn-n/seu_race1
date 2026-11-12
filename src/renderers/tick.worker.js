// Timer in a worker: unlike page timers it is not throttled when Logic Pro is
// in front and the browser window is partly or fully covered.
let timer = null;
self.onmessage = ({ data }) => {
  clearInterval(timer);
  timer = data > 0 ? setInterval(() => self.postMessage(0), data) : null;
};
