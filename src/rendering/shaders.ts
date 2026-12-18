// GLSL sources for the globe preview (WebGL2 / GLSL ES 3.00).

export const VERTEX_SRC = /* glsl */ `#version 300 es
in vec3 position;
in vec3 color;
uniform mat4 uProjection;
uniform mat4 uView;
uniform mat4 uRotation;
out vec3 vColor;
out vec3 vNormal;
void main() {
  vec4 world = uRotation * vec4(position, 1.0);
  vNormal = world.xyz;
  vColor = color;
  gl_Position = uProjection * uView * world;
}
`;

export const FRAGMENT_SRC = /* glsl */ `#version 300 es
precision highp float;
in vec3 vColor;
in vec3 vNormal;
uniform vec3 uLightDir;
uniform float uLighting;
out vec4 outColor;
void main() {
  vec3 n = normalize(vNormal);
  float diffuse = max(dot(n, normalize(uLightDir)), 0.0);
  float shade = mix(1.0, 0.35 + 0.75 * diffuse, uLighting);
  outColor = vec4(vColor * shade, 1.0);
}
`;
