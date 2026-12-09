import { Frustum, Matrix4, Sphere } from 'three';

export function createRenderVisibility(camera) {
  const frustum = new Frustum();
  const projection = new Matrix4();
  const bounds = new Sphere();
  return {
    update() {
      frustum.setFromProjectionMatrix(projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    },
    includes(point, radius = 1) {
      bounds.center.set(point.x, (point.y ?? 0) + 0.75, point.z);
      bounds.radius = radius;
      return frustum.intersectsSphere(bounds);
    },
  };
}
